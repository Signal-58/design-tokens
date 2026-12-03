/**
 * The parts of Figma's variables API the modules use, for tests: collections, modes, variables and
 * aliases, plus `root.documentColorProfile` (Display P3).
 */
import { inFile } from './file-guard'

interface MockVariable {
  id: string
  name: string
  variableCollectionId: string
  resolvedType: string
  scopes: string[]
  codeSyntax: { WEB?: string }
  description: string
  valuesByMode: Record<string, unknown>
  setValueForMode: (modeId: string, value: unknown) => void
  setVariableCodeSyntax: (platform: 'WEB', value: string) => void
}

interface MockCollection {
  id: string
  name: string
  defaultModeId: string
  modes: { modeId: string; name: string }[]
  renameMode: (modeId: string, name: string) => void
  addMode: (name: string) => string
}

type Seed = Omit<
  MockVariable,
  'id' | 'setValueForMode' | 'setVariableCodeSyntax' | 'scopes' | 'codeSyntax' | 'description'
> &
  Partial<Pick<MockVariable, 'scopes' | 'codeSyntax' | 'description'>>

/** The parts of Figma's variables API the module uses: collections, modes, variables, aliases. */
export function mockFigma(collectionNames: string[], seed: Seed[] = []) {
  let nextId = 1
  const collections: MockCollection[] = []
  const makeCollection = (name: string): MockCollection => {
    const i = collections.length
    const c: MockCollection = {
      id: `c${i}`,
      name,
      defaultModeId: `m${i}`,
      modes: [{ modeId: `m${i}`, name: 'Mode 1' }],
      renameMode(modeId, newName) {
        c.modes.find((m) => m.modeId === modeId)!.name = newName
      },
      addMode(modeName) {
        const modeId = `m${i}-${c.modes.length}`
        c.modes.push({ modeId, name: modeName })
        return modeId
      },
    }
    collections.push(c)
    return c
  }
  collectionNames.forEach(makeCollection)
  const variables: MockVariable[] = []
  const make = (init: Seed): MockVariable => {
    const v: MockVariable = {
      scopes: ['ALL_SCOPES'],
      codeSyntax: {},
      description: '',
      ...init,
      id: `v${nextId++}`,
      setValueForMode(modeId, value) {
        v.valuesByMode[modeId] = value
      },
      setVariableCodeSyntax(platform, value) {
        v.codeSyntax = { ...v.codeSyntax, [platform]: value }
      },
    }
    variables.push(v)
    return v
  }
  seed.forEach(make)
  const figma = {
    root: { documentColorProfile: 'DISPLAY_P3' },
    variables: {
      getLocalVariableCollectionsAsync: async () => collections,
      getLocalVariablesAsync: async () => variables,
      createVariableCollection: (name: string) => makeCollection(name),
      createVariable: (name: string, collection: { id: string }, type: string) =>
        make({ name, variableCollectionId: collection.id, resolvedType: type, valuesByMode: {} }),
      createVariableAlias: (variable: MockVariable) => ({
        type: 'VARIABLE_ALIAS',
        id: variable.id,
      }),
    },
  }
  const collectionId = (name: string) => collections.find((c) => c.name === name)!.id
  const find = (collection: string, name: string) => {
    const c = collections.find((x) => x.name === collection)!
    return variables.find((v) => v.variableCollectionId === c.id && v.name === name)
  }
  const valueOf = (collection: string, name: string, mode?: string) => {
    const c = collections.find((x) => x.name === collection)!
    const modeId = mode ? c.modes.find((m) => m.name === mode)!.modeId : c.defaultModeId
    const value = find(collection, name)?.valuesByMode[modeId]
    const target =
      value && typeof value === 'object' && 'id' in value
        ? variables.find((v) => v.id === (value as { id: string }).id)
        : undefined
    return target ? `→ ${target.name}` : value
  }
  return { figma, variables, collections, collectionId, find, valueOf }
}

export async function run(script: string, figma: unknown) {
  const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor
  return new AsyncFunction('figma', script)(inFile(figma as object))
}
