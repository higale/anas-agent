import { invokeCapability } from '../../runtime/toolInvocation'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { resolve } from 'node:path'

const configMocks = vi.hoisted(() => ({
  consumePendingAvatarUpdate: vi.fn(),
  updateConfigValue: vi.fn()
}))

vi.mock('../config/appConfig', () => ({
  assistantNewAvatarKey: 'profile.assistant.new_avatar',
  updateConfigValue: configMocks.updateConfigValue
}))

vi.mock('../avatarConfigService', () => ({
  consumePendingAvatarUpdate: configMocks.consumePendingAvatarUpdate
}))

import { configToolDefinitions } from './configTools'

beforeEach(() => {
  configMocks.updateConfigValue.mockReset()
  configMocks.consumePendingAvatarUpdate.mockReset().mockResolvedValue({ applied: false })
  configMocks.updateConfigValue.mockResolvedValue({
    changed: true,
    config: 'settings',
    key: 'speech_reply.enabled',
    snapshot: { secret: 'must-not-leak' },
    value: true
  })
})

async function invokeConfig(input: Record<string, unknown>) {
  return String((await invokeCapability(configToolDefinitions('/workspace')[0], input, {})).content)
}

describe('update_config tool', () => {
  it('marks a rejected configuration update as an explicit tool failure', async () => {
    configMocks.updateConfigValue.mockRejectedValue(new Error('Setting is not writable.'))
    const result = await invokeCapability(configToolDefinitions('/workspace')[0], {
      config: 'settings', key: 'profile.assistant.name', value: 'test'
    }, {})
    expect(result.status).toBe('error')
    expect(JSON.parse(String(result.content))).toEqual({ ok: false, error: 'Setting is not writable.' })
  })

  it('passes native JSON values to the settings config service without exposing the snapshot', async () => {

    const result = await invokeConfig({
      summary: 'Enable speech replies',
      config: 'settings',
      key: 'speech_reply.enabled',
      value: true
    })

    expect(configMocks.updateConfigValue).toHaveBeenCalledWith(
      'settings',
      'speech_reply.enabled',
      true
    )
    expect(JSON.parse(result)).toEqual({
      ok: true,
      changed: true,
      config: 'settings',
      key: 'speech_reply.enabled',
      value: true
    })
    expect(result).not.toContain('must-not-leak')
  })

  it('retries a JSON-encoded value after strict native-value validation rejects it', async () => {
    configMocks.updateConfigValue
      .mockRejectedValueOnce(new Error('Config value for settings.theme is invalid or non-canonical.'))
      .mockResolvedValueOnce({
        changed: true,
        config: 'settings',
        key: 'theme',
        snapshot: {},
        value: 'dark'
      })

    const result = await invokeConfig({
      summary: 'Change the application theme',
      config: 'settings',
      key: 'theme',
      value: '"dark"'
    })

    expect(configMocks.updateConfigValue).toHaveBeenNthCalledWith(
      1,
      'settings',
      'theme',
      '"dark"'
    )
    expect(configMocks.updateConfigValue).toHaveBeenNthCalledWith(2, 'settings', 'theme', 'dark')
    expect(JSON.parse(result)).toEqual({
      ok: true,
      changed: true,
      config: 'settings',
      key: 'theme',
      value: 'dark'
    })
  })

  it('returns configuration errors as tool output instead of failing the agent run', async () => {
    configMocks.updateConfigValue.mockRejectedValue(new Error('Config key settings.unknown does not exist.'))

    const result = await invokeConfig({
      summary: 'Update an application setting',
      config: 'settings',
      key: 'unknown',
      value: true
    })

    expect(JSON.parse(result)).toEqual({
      ok: false,
      error: 'Config key settings.unknown does not exist.'
    })
  })

  it('does not retry JSON text after a persistence failure', async () => {
    configMocks.updateConfigValue.mockRejectedValue(new Error('Failed to write config.'))

    const result = await invokeConfig({
      summary: 'Change the application theme',
      config: 'settings',
      key: 'theme',
      value: '"dark"'
    })

    expect(configMocks.updateConfigValue).toHaveBeenCalledOnce()
    expect(JSON.parse(result)).toEqual({ ok: false, error: 'Failed to write config.' })
  })

  it('rejects unsupported config documents and non-JSON values at the schema boundary', async () => {

    await expect(invokeConfig({ summary: 'Change the application theme', config: 'models', key: 'theme', value: 'dark' }))
      .rejects.toThrow()
    await expect(invokeConfig({ summary: 'Change the application theme', config: 'settings', key: 'theme' }))
      .rejects.toThrow()
    expect(configMocks.updateConfigValue).not.toHaveBeenCalled()
  })

  it.each(['images/avatar.svg', resolve('/workspace/absolute-avatar.png')])('resolves image path %s and consumes the request', async path => {
    const absolute = resolve('/workspace',path), request = { type:'image',path:absolute }
    configMocks.updateConfigValue.mockResolvedValue({changed:true,config:'settings',key:'profile.assistant.new_avatar',value:request})
    configMocks.consumePendingAvatarUpdate.mockResolvedValue({applied:true})
    const result = JSON.parse(await invokeConfig({ summary:'Change avatar',config:'settings',key:'profile.assistant.new_avatar',value:{type:'image',path} }))
    expect(configMocks.updateConfigValue).toHaveBeenCalledWith('settings','profile.assistant.new_avatar',request)
    expect(configMocks.consumePendingAvatarUpdate).toHaveBeenCalledWith(request)
    expect(result).toMatchObject({ok:true,avatar_updated:true,value:null})
  })
  it.each([{type:'emoji',emoji:'🍍'},{type:'icon',name:'pineapple',color:'green'},{type:'default'}])('accepts $type without expanding the tool schema',async request => {
    configMocks.updateConfigValue.mockResolvedValue({changed:true,config:'settings',key:'profile.assistant.new_avatar',value:request})
    configMocks.consumePendingAvatarUpdate.mockResolvedValue({applied:true})
    const result = JSON.parse(await invokeConfig({summary:'Change avatar',config:'settings',key:'profile.assistant.new_avatar',value:request}))
    expect(configMocks.consumePendingAvatarUpdate).toHaveBeenCalledWith(request)
    expect(result).toMatchObject({ok:true,avatar_updated:true})
  })
  it('reports a failed image request without claiming success',async () => {
    const request = {type:'image',path:'/missing.png'}
    configMocks.updateConfigValue.mockResolvedValue({key:'profile.assistant.new_avatar',value:request})
    configMocks.consumePendingAvatarUpdate.mockRejectedValue(new Error('Image failed'))
    expect(JSON.parse(await invokeConfig({summary:'Change avatar',config:'settings',key:'profile.assistant.new_avatar',value:request}))).toEqual({ok:false,error:'Image failed'})
  })
})
