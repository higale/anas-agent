import { AsyncLocalStorage } from 'node:async_hooks'
import { readFile } from 'node:fs/promises'
import { writeJsonFileAtomic, writeTextFileAtomic } from './atomicJson'
import { withApplicationDataMutation } from './applicationDataSnapshot'

interface ConfigSnapshot<T> {
  path: string
  content: string
  document: Record<string, unknown>
  value: T
  active: boolean
  commits: Promise<unknown>
}

export interface ResourceConfigDefinition<T> {
  /** Initializes the existing config template, without reading live resource packages. */
  file(): Promise<string>
  parse(document: unknown): T
  serialize(value: T): Record<string, unknown>
  conflict: string
}

export interface PreparedResourceConfig<T> {
  path: string
  before: string
  after: string
  value: T
  document: Record<string, unknown>
}

/** One configuration snapshot per operation, with a single checked persistence boundary. */
export function createResourceConfigWriter<T>(definition: ResourceConfigDefinition<T>) {
  const scope = new AsyncLocalStorage<ConfigSnapshot<T>>()
  let tail: Promise<unknown> = Promise.resolve()

  async function load(): Promise<ConfigSnapshot<T>> {
    const path = await definition.file()
    const content = await readFile(path, 'utf8')
    try {
      const document: Record<string, unknown> = JSON.parse(content)
      return { path, content, document, value: definition.parse(document), active: true, commits: Promise.resolve() }
    } catch (error) {
      throw new Error(`Invalid resource configuration ${path}: ${String(error)}`, { cause: error })
    }
  }

  function current(): ConfigSnapshot<T> {
    const snapshot = scope.getStore()
    if (!snapshot?.active) throw new Error('Resource changes require an active configuration operation.')
    return snapshot
  }

  function run<R>(operation: (value: T) => Promise<R>): Promise<R> {
    const inherited = scope.getStore()
    if (inherited?.active) return operation(inherited.value)
    const result = tail.then(() => withApplicationDataMutation(async () => {
      const snapshot = await load()
      try { return await scope.run(snapshot, () => operation(snapshot.value)) }
      finally { snapshot.active = false }
    }))
    tail = result.catch(() => undefined)
    return result
  }

  function prepare(value: T, revision?: string): PreparedResourceConfig<T> {
    const snapshot = current()
    const document = { ...snapshot.document, ...definition.serialize(value), ...(revision ? { revision } : {}) }
    definition.parse(document)
    return { path: snapshot.path, before: snapshot.content, after: `${JSON.stringify(document, null, 2)}\n`, value, document }
  }

  async function publish(prepared: PreparedResourceConfig<T>): Promise<void> {
    const snapshot = current()
    const result = snapshot.commits.then(async () => {
      const { path, before: expected, after: content, value, document } = prepared
      if (path !== snapshot.path || expected !== snapshot.content) throw new Error(definition.conflict)
      const check = async () => {
        if (await readFile(snapshot.path, 'utf8') !== expected) throw new Error(definition.conflict)
      }
      if (content === expected) { await check(); return }
      await writeJsonFileAtomic(snapshot.path, document, check)
      snapshot.content = content
      snapshot.document = document
      snapshot.value = value
    })
    snapshot.commits = result.catch(() => undefined)
    await result
  }

  async function commit(value: T): Promise<void> {
    await current().commits
    await publish(prepare(value))
  }

  async function assertCurrent(): Promise<void> {
    const snapshot = current()
    await snapshot.commits
    if (await readFile(snapshot.path, 'utf8') !== snapshot.content) throw new Error(definition.conflict)
  }

  async function restore(prepared: PreparedResourceConfig<T>): Promise<void> {
    const snapshot = current()
    const result = snapshot.commits.then(async () => {
      if (snapshot.path !== prepared.path || snapshot.content !== prepared.after) throw new Error(definition.conflict)
      const document = JSON.parse(prepared.before), value = definition.parse(document)
      await writeTextFileAtomic(prepared.path, prepared.before, async () => {
        if (await readFile(prepared.path, 'utf8') !== prepared.after) throw new Error(definition.conflict)
      })
      snapshot.content = prepared.before
      snapshot.document = document
      snapshot.value = value
    })
    snapshot.commits = result.catch(() => undefined)
    await result
  }

  return { run, read: () => run(async value => value), prepare, publish, restore, commit, assertCurrent }
}
