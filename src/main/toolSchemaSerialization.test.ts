import { z } from 'zod/v3'
import { describe, expect, it } from 'vitest'
import { commandShellMetadata } from '@shared/commandShell'
import { serializeToolDefinition } from './toolSchemaSerialization'
import { defineContentTool } from '../runtime/toolDefinition'
import { fileToolDefinitions } from './llm/fileTools'
import { modelToolDeclaration } from './agent/modelToolDeclarations'
import { toolDefinitionText } from '../renderer/src/ui/settings/toolDefinitionText'
import codexPatchSpec from './codexPatchSpec.json'

describe('tool schema serialization', () => {
  it('previews flat patch parameters and preserves the Responses Freeform declaration in every mode', () => {
    const patch = fileToolDefinitions({ primaryFolder: process.cwd(), maxReadBytes: 1000 }).find(tool => tool.name === 'apply_patch')!
    const preview = serializeToolDefinition(patch)
    for (const mode of ['strict_approval', 'smart_approval', 'full_access'] as const) {
      const displayed = JSON.parse(toolDefinitionText(preview, mode))
      const smart = mode === 'smart_approval'
      const tool = { ...patch, metadata: { ...patch.metadata, smartApproval: smart } }
      expect(displayed).toEqual(modelToolDeclaration(tool, 'openai_chat_completions').function)
      expect(displayed.parameters).toEqual(modelToolDeclaration(tool, 'anthropic_messages').input_schema)
      expect(displayed.parameters.required).toEqual(smart ? ['patch', 'needs_approval'] : ['patch'])
      expect(JSON.parse(toolDefinitionText(preview, mode, 'freeform'))).toEqual(codexPatchSpec)
    }
    expect(serializeToolDefinition({ ...patch, metadata: undefined }).freeformDefinition).toBeUndefined()
  })

  it('describes native inputs without executing transforms or business handlers', () => {
    let invoked = false
    const definition = defineContentTool({
      name: 'native_settings', description: 'Native tool.',
      inputSchema: z.object({ count: z.number().default(0), enabled: z.boolean().default(false),
        value: z.string().transform(() => { throw new Error('Description must not transform input.') }) }),
      execute: () => { invoked = true }
    })
    const description = serializeToolDefinition(definition)
    expect(description.inputSchema).toMatchObject({ properties: { count: { default: 0 }, enabled: { default: false } }, required: ['value'] })
    expect(invoked).toBe(false)
  })

  it('reports unsupported descriptions rather than sending executable schema objects to the renderer', () => {
    expect(() => serializeToolDefinition({ name: 'unsupported', description: '', inputSchema: {
      '~standard': { vendor: 'other', version: 1, validate: () => ({ value: {} }) }
    } })).toThrow('Schema does not provide a JSON input description')
  })

  it('maps only verified command-shell metadata to the stable capability ID', () => {
    const shell = defineContentTool({
      name: 'pwsh',
      description: 'Run PowerShell.',
      metadata: commandShellMetadata(),
      execute: async () => 'ok',
      inputSchema: z.object({ command: z.string() })
    })
    const unrelated = defineContentTool({
      name: 'external_tool',
      description: 'External tool.',
      metadata: { anasCapabilityId: 'run_shell' },
      execute: async () => 'ok',
      inputSchema: z.object({})
    })

    const preview = serializeToolDefinition(shell)
    expect(preview.capabilityId).toBe('run_shell')
    const smart = JSON.parse(toolDefinitionText(preview, 'smart_approval'))
    const strict = JSON.parse(toolDefinitionText(preview, 'strict_approval'))
    expect(strict).toEqual(JSON.parse(toolDefinitionText(preview, 'full_access')))
    expect(strict).toEqual({ name: 'pwsh', description: shell.description, parameters: preview.inputSchema })
    expect(strict.parameters.properties).not.toHaveProperty('needs_approval')
    expect(smart).toEqual({ ...strict, parameters: {
      ...strict.parameters, required: ['command', 'needs_approval'],
      properties: { ...strict.parameters.properties, needs_approval: expect.objectContaining({ type: 'boolean', default: true }) }
    } })
    expect(smart.parameters).toEqual(modelToolDeclaration({ ...shell, metadata: { ...shell.metadata, smartApproval: true } }, 'openai_responses').parameters)
    expect(serializeToolDefinition(unrelated).capabilityId).toBeUndefined()
  })
})
