import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, parse } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const tempDirs: string[] = []
const originalExecPathDescriptor = Object.getOwnPropertyDescriptor(process, 'execPath')
const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform')
const originalAppImage = process.env.APPIMAGE
const originalPortableExecutableFile = process.env.PORTABLE_EXECUTABLE_FILE

interface LoadDataDirOptions {
  appImagePath?: string
  documentsPath?: string
  executablePath?: string
  isPackaged?: boolean
  platform?: NodeJS.Platform
  portableExecutablePath?: string
}

async function loadDataDir({
  appImagePath,
  documentsPath,
  executablePath = '/Applications/Anas.app/Contents/MacOS/Anas',
  isPackaged = true,
  platform = process.platform,
  portableExecutablePath
}: LoadDataDirOptions = {}) {
  vi.resetModules()
  const home = await realpath(await mkdtemp(join(tmpdir(), 'anas-data-dir-')))
  const documents = documentsPath ?? join(home, 'Documents')
  const defaultUserData = join(home, 'AppData', 'Anas')
  let userData = defaultUserData
  const appMock = {
    isPackaged,
    getAppPath: () => '/app',
    getPath: vi.fn((name: string) => {
      if (name === 'documents') return documents
      if (name === 'appData') return join(home, 'AppData')
      if (name === 'userData') return userData
      throw new Error(`Unexpected Electron path: ${name}`)
    }),
    setPath: vi.fn((name: string, value: string) => {
      if (name !== 'userData') throw new Error(`Unexpected Electron path: ${name}`)
      userData = value
    }),
    requestSingleInstanceLock: vi.fn(() => true),
    releaseSingleInstanceLock: vi.fn()
  }

  tempDirs.push(home)
  Object.defineProperty(process, 'execPath', { configurable: true, value: executablePath })
  Object.defineProperty(process, 'platform', { configurable: true, value: platform })
  if (appImagePath === undefined) delete process.env.APPIMAGE
  else process.env.APPIMAGE = appImagePath
  if (portableExecutablePath === undefined) delete process.env.PORTABLE_EXECUTABLE_FILE
  else process.env.PORTABLE_EXECUTABLE_FILE = portableExecutablePath
  vi.doMock('electron', () => ({ app: appMock }))
  vi.doMock('node:os', () => ({ homedir: () => home }))

  return {
    appMock,
    dataDir: await import('./dataDir'),
    defaultUserData,
    documents,
    home
  }
}

afterEach(async () => {
  if (originalExecPathDescriptor) Object.defineProperty(process, 'execPath', originalExecPathDescriptor)
  if (originalPlatformDescriptor) Object.defineProperty(process, 'platform', originalPlatformDescriptor)
  if (originalAppImage === undefined) delete process.env.APPIMAGE
  else process.env.APPIMAGE = originalAppImage
  if (originalPortableExecutableFile === undefined) delete process.env.PORTABLE_EXECUTABLE_FILE
  else process.env.PORTABLE_EXECUTABLE_FILE = originalPortableExecutableFile
  vi.doUnmock('electron')
  vi.doUnmock('node:os')
  vi.resetModules()
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('physical program name resolution', () => {
  it('uses the outer macOS application bundle name', async () => {
    const { dataDir: { resolveProgramName } } = await loadDataDir()

    expect(resolveProgramName('darwin', '/Applications/Anas Work.app/Contents/MacOS/Anas')).toBe('Anas Work')
  })

  it('preserves characters that are valid in a physical macOS bundle name', async () => {
    const { dataDir: { resolveProgramName } } = await loadDataDir()

    expect(resolveProgramName('darwin', '/Applications/Anas\\Work.app/Contents/MacOS/Anas')).toBe('Anas\\Work')
  })

  it('uses the portable executable name on Windows', async () => {
    const { dataDir: { resolveProgramName } } = await loadDataDir()

    expect(resolveProgramName(
      'win32',
      'C:\\Users\\user\\AppData\\Local\\Temp\\Anas.exe',
      'D:\\Tools\\Anas Work.exe'
    )).toBe('Anas Work')
  })

  it('uses the physical executable name for an installed Windows application', async () => {
    const { dataDir: { resolveProgramName } } = await loadDataDir()

    expect(resolveProgramName('win32', 'D:\\Tools\\Anas Research.exe')).toBe('Anas Research')
  })

  it('uses the AppImage file name on Linux', async () => {
    const { dataDir: { resolveProgramName } } = await loadDataDir()

    expect(resolveProgramName(
      'linux',
      '/tmp/.mount_anas/anas',
      undefined,
      '/home/user/Applications/Anas Work.AppImage'
    )).toBe('Anas Work')
  })

  it('uses the executable file name for a regular Linux binary', async () => {
    const { dataDir: { resolveProgramName } } = await loadDataDir()

    expect(resolveProgramName('linux', '/opt/Anas Research/anas-research')).toBe('anas-research')
  })
})

describe('application data directory', () => {
  it.each(['win32', 'darwin', 'linux'] as const)('leaves old application data untouched on %s', async (platform) => {
    const { dataDir, home, appMock } = await loadDataDir({ platform })
    const originalRoots = ['.galeAnas', '.galeAnas Work', '.anas-next']
    for (const name of originalRoots) {
      await mkdir(join(home, name, 'config'), { recursive: true })
      await writeFile(join(home, name, 'config', 'models.json'), 'old configuration sentinel')
    }
    dataDir.configureDataRuntime(['Anas'])
    expect(dataDir.getDataDir()).toBe(join(home, '.anas'))
    expect(dataDir.getExplicitDataDir()).toBeUndefined()
    expect(appMock.setPath).not.toHaveBeenCalled()
    expect(existsSync(join(home, '.anas', 'electron'))).toBe(false)
    expect(existsSync(dataDir.getConfigFile('models.json'))).toBe(false)
    for (const name of originalRoots) {
      expect(await readFile(join(home, name, 'config', 'models.json'), 'utf8')).toBe('old configuration sentinel')
      expect(existsSync(join(home, name, 'electron'))).toBe(false)
    }
  })

  it('keeps catalog and conversation paths within the selected data directory', async () => {
    const { dataDir, home } = await loadDataDir()
    const selected = join(home, 'profile')

    expect(dataDir.getAgentCatalogFile(selected)).toBe(join(selected, 'db', 'catalog.sqlite'))
    expect(dataDir.getProjectStoreFile(selected)).toBe(join(selected, 'db', 'projects', 'state.json'))
    expect(dataDir.getInputHistoryFile(selected)).toBe(join(selected, 'db', 'input_history.json'))
    expect(dataDir.getAgentConversationDatabaseFile('conversation-1', selected)).toBe(join(selected, 'db', 'projects', 'default-workspace', 'conversations', 'conversation-1', 'conversation.sqlite'))
    for (const id of ['../outside', 'nested/thread', 'nested\\thread', 'CON', 'thread:stream', '']) {
      expect(() => dataDir.getAgentConversationDatabaseFile(id, selected)).toThrow('not a valid storage directory name')
    }
    expect(existsSync(selected)).toBe(false)
  })

  it('keeps packaged app data under .anas and uses the OS default Electron userData even when the program is renamed', async () => {
    const { appMock, dataDir, defaultUserData, home } = await loadDataDir({
      executablePath: '/Applications/Anas Work.app/Contents/MacOS/Anas'
    })

    expect(dataDir.getDataDir()).toBe(join(home, '.anas'))
    expect(dataDir.getConfigFile()).toBe(join(home, '.anas', 'config', 'settings.json'))
    expect(dataDir.getSystemSkillsDir()).toBe(join(process.resourcesPath, 'data', 'skills'))
    expect(dataDir.getSkillExamplesDir()).toBe(join(process.resourcesPath, 'data', 'examples', 'skills'))
    expect(dataDir.getToolExamplesDir()).toBe(join(process.resourcesPath, 'data', 'examples', 'tools'))
    expect(dataDir.getPluginExamplesDir()).toBe(join(process.resourcesPath, 'data', 'examples', 'plugins'))
    expect(dataDir.getFileEditRecordsDir('conversation-1')).toBe(join(home, '.anas', 'db', 'projects', 'default-workspace', 'conversations', 'conversation-1', 'file_edits'))
    expect(dataDir.getFileEditRecordsDir('conversation-1')).not.toContain(join('.anas', 'tmp'))
    expect(existsSync(dataDir.getDataDir())).toBe(false)

    dataDir.configureDataRuntime(['Anas'])

    expect(existsSync(dataDir.getDataDir())).toBe(true)
    expect(existsSync(join(dataDir.getDataDir(), 'electron'))).toBe(false)
    expect(dataDir.getExplicitDataDir()).toBeUndefined()
    expect(dataDir.getElectronUserDataDir()).toBe(defaultUserData)
    expect(appMock.setPath).not.toHaveBeenCalled()
  })

  it('uses the same isolated data directory during development', async () => {
    const { dataDir, home } = await loadDataDir({
      executablePath: '/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron',
      isPackaged: false
    })

    expect(dataDir.getDataDir()).toBe(join(home, '.anas'))
  })

  it('uses generated examples in development and distributed resources when packaged', async () => {
    const development = await loadDataDir({ isPackaged: false })
    expect(development.dataDir.getBundledExamplesDir()).toBe(join('/app', 'out', 'examples'))
    const packaged = await loadDataDir()
    expect(packaged.dataDir.getBundledExamplesDir()).toBe(join(process.resourcesPath, 'data', 'examples'))
  })

  it('uses an absolute custom data directory from the startup arguments', async () => {
    const { appMock, dataDir, home } = await loadDataDir()
    const customDataDir = join(home, 'Anas profiles', 'research')

    dataDir.configureDataRuntime(['Anas', '--data-dir', customDataDir])

    expect(dataDir.getDataDir()).toBe(customDataDir)
    expect(dataDir.getExplicitDataDir()).toBe(customDataDir)
    expect(dataDir.getElectronUserDataDir()).toBe(join(customDataDir, 'electron'))
    expect(dataDir.getConfigFile()).toBe(join(customDataDir, 'config', 'settings.json'))
    expect(existsSync(customDataDir)).toBe(true)
    expect(existsSync(join(customDataDir, 'electron'))).toBe(true)
    expect(appMock.setPath).toHaveBeenCalledWith('userData', join(customDataDir, 'electron'))
  })

  it.each(['absolute', 'tilde', 'positional'] as const)('treats the default data directory as no argument (%s)', async mode => {
    const { appMock, dataDir, defaultUserData, home } = await loadDataDir()
    const explicitDefault = join(home, '.anas')
    const args = mode === 'positional' ? [explicitDefault] : ['--data-dir', mode === 'tilde' ? '~/.anas' : explicitDefault]

    dataDir.configureDataRuntime(['Anas', ...args], join(home, 'launcher'))

    expect(dataDir.acquireRuntimeLock()).toBe(true)
    expect(dataDir.getDataDir()).toBe(explicitDefault)
    expect(dataDir.getExplicitDataDir()).toBeUndefined()
    expect(dataDir.getElectronUserDataDir()).toBe(defaultUserData)
    expect(existsSync(join(explicitDefault, 'electron'))).toBe(false)
    expect(appMock.setPath).not.toHaveBeenCalled()
  })

  it('keeps the OS default Electron userData when --data-dir is a link to the default .anas directory', async () => {
    const { appMock, dataDir, defaultUserData, home } = await loadDataDir()
    const defaultDir = join(home, '.anas')
    const linkDir = join(home, 'anas-default-link')
    await mkdir(defaultDir, { recursive: true })
    await symlink(defaultDir, linkDir, process.platform === 'win32' ? 'junction' : 'dir')

    dataDir.configureDataRuntime(['Anas', '--data-dir', linkDir])

    expect(dataDir.acquireRuntimeLock()).toBe(true)
    expect(dataDir.getDataDir()).toBe(defaultDir)
    expect(dataDir.getExplicitDataDir()).toBeUndefined()
    expect(dataDir.getElectronUserDataDir()).toBe(defaultUserData)
    expect(existsSync(join(defaultDir, 'electron'))).toBe(false)
    expect(appMock.setPath).not.toHaveBeenCalled()
  })

  it('normalizes a linked custom --data-dir to the same Electron userData directory', async () => {
    const { appMock, dataDir, home } = await loadDataDir()
    const customDataDir = join(home, 'Anas profiles', 'shared')
    const linkDir = join(home, 'shared-link')
    await mkdir(customDataDir, { recursive: true })
    await symlink(customDataDir, linkDir, process.platform === 'win32' ? 'junction' : 'dir')

    dataDir.configureDataRuntime(['Anas', '--data-dir', linkDir])

    expect(dataDir.getDataDir()).toBe(customDataDir)
    expect(dataDir.getExplicitDataDir()).toBe(customDataDir)
    expect(dataDir.getElectronUserDataDir()).toBe(join(customDataDir, 'electron'))
    expect(appMock.setPath).toHaveBeenCalledWith('userData', join(customDataDir, 'electron'))
  })

  it('uses the same lock for a linked default root and its real path, independently of the Electron profile', async () => {
    const { appMock, dataDir, defaultUserData, home } = await loadDataDir()
    const target = join(home, 'physical')
    await mkdir(target)
    await symlink(target, join(home, '.anas'), process.platform === 'win32' ? 'junction' : 'dir')
    const locks = new Set<string>()
    appMock.requestSingleInstanceLock.mockImplementation(() => {
      const path = appMock.getPath('userData')
      if (locks.has(path)) return false
      locks.add(path)
      return true
    })

    dataDir.configureDataRuntime(['Anas'])
    expect(dataDir.acquireRuntimeLock()).toBe(true)
    expect(appMock.getPath('userData')).toBe(defaultUserData)

    const alternate = join(home, 'alternate')
    appMock.setPath('userData', alternate)
    dataDir.configureDataRuntime(['Anas', '--data-dir', target])
    expect(dataDir.acquireRuntimeLock()).toBe(false)
    expect(locks.has(defaultUserData)).toBe(true)
    expect(existsSync(join(target, 'electron'))).toBe(false)
    expect(appMock.getPath('userData')).toBe(alternate)

    const independent = join(home, 'independent')
    dataDir.configureDataRuntime(['Anas', independent])
    expect(dataDir.acquireRuntimeLock()).toBe(true)
    expect(appMock.getPath('userData')).toBe(join(independent, 'electron'))
  })

  it('restores the configured Electron profile when acquiring the lock throws', async () => {
    const { appMock, dataDir, home } = await loadDataDir()
    dataDir.configureDataRuntime(['Anas'])
    const alternate = join(home, 'alternate')
    appMock.setPath('userData', alternate)
    appMock.requestSingleInstanceLock.mockImplementation(() => { throw new Error('Lock failed') })
    expect(() => dataDir.acquireRuntimeLock()).toThrow('Lock failed')
    expect(appMock.getPath('userData')).toBe(alternate)
  })

  it('resolves an equals-form relative custom data directory from the launch directory', async () => {
    const { dataDir, home } = await loadDataDir()
    const launchDir = join(home, 'launcher')

    dataDir.configureDataRuntime(['Anas', '--data-dir=profiles/research'], launchDir)

    expect(dataDir.getDataDir()).toBe(join(launchDir, 'profiles', 'research'))
  })

  it('uses a direct positional directory argument', async () => {
    const { dataDir, home } = await loadDataDir()
    const launchDir = join(home, 'launcher')

    dataDir.configureDataRuntime(['Anas', 'profiles/research'], launchDir)

    expect(dataDir.getDataDir()).toBe(join(launchDir, 'profiles', 'research'))
  })

  it('skips the Electron application entry before reading a development positional argument', async () => {
    const { dataDir, home } = await loadDataDir({ isPackaged: false })
    const launchDir = join(home, 'launcher')

    dataDir.configureDataRuntime(['electron', '.', 'profiles/research'], launchDir)

    expect(dataDir.getDataDir()).toBe(join(launchDir, 'profiles', 'research'))
  })

  it('rejects missing, empty, duplicate, and filesystem-root data directory arguments', async () => {
    const { dataDir, home } = await loadDataDir()

    expect(() => dataDir.resolveDataDirArgument(['Anas', '--data-dir'])).toThrow('requires a directory path')
    expect(() => dataDir.resolveDataDirArgument(['Anas', '--data-dir='])).toThrow('non-empty directory path')
    expect(() => dataDir.resolveDataDirArgument([
      'Anas',
      '--data-dir', join(home, 'one'),
      '--data-dir', join(home, 'two')
    ])).toThrow('may only be specified once')
    expect(() => dataDir.resolveDataDirArgument([
      'Anas',
      join(home, 'one'),
      '--data-dir', join(home, 'two')
    ])).toThrow('may only be specified once')
    expect(() => dataDir.resolveDataDirArgument(['Anas', '--data-dir', parse(home).root])).toThrow('filesystem root')
  })

  it('uses the system Documents directory directly for the default workspace', async () => {
    const { appMock, dataDir, documents } = await loadDataDir({
      executablePath: '/Applications/Anas Work.app/Contents/MacOS/Anas'
    })

    expect(dataDir.getDefaultWorkspaceDir()).toBe(documents)
    expect(appMock.getPath).toHaveBeenCalledWith('documents')
  })

  it('keeps the default workspace in Documents when using a custom data directory', async () => {
    const { dataDir, documents, home } = await loadDataDir()
    const customDataDir = join(home, 'research')
    dataDir.configureDataRuntime(['Anas', '--data-dir', customDataDir])

    expect(dataDir.getDefaultWorkspaceDir()).toBe(documents)
  })
})
