import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterAll, describe, expect, it } from 'vitest'

import {
  buildFigmaPlugin,
  buildSeedScript,
  buildSeedSpec,
  buildVariablesScript,
  builtFiles,
  checkTokens,
  dtcgFiles,
  initProject,
  loadTokensConfig,
  seedSpecFor,
  starterSemantics,
  variablesSpecFor,
  type TokensConfig,
  type VariablesSpec,
} from '../src/index'
import { FILE, inFile } from './file-guard'
import { mockFigma, run } from './mock-figma'

const PACKAGE = path.resolve(__dirname, '..')
const roots: string[] = []

/** A project from `init`, with the package linked in as pnpm would. */
async function starterProject(): Promise<{ root: string; config: TokensConfig }> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 's58-tokens-seed-'))
  fs.mkdirSync(path.join(root, 'node_modules/@signal58'), { recursive: true })
  fs.symlinkSync(PACKAGE, path.join(root, 'node_modules/@signal58/design-tokens'), 'dir')
  roots.push(root)
  initProject({ name: 'Acme' }, { root })
  const config = await loadTokensConfig(path.join(root, 'design-tokens/tokens.config.ts'))
  return { root, config }
}

afterAll(() => {
  for (const root of roots) fs.rmSync(root, { recursive: true, force: true })
})

const count = (spec: VariablesSpec, name: string) =>
  spec.collections.find((c) => c.name === name)?.variables.length

const valueIn = (spec: VariablesSpec, collection: string, name: string) => {
  const v = spec.collections
    .find((c) => c.name === collection)!
    .variables.find((x) => x.name === name)!
  return 'value' in v ? v.value : undefined
}

describe('the starter semantics', () => {
  it('is the lean core: four text families, the agreed buttons, no hues, Tag or duotones', () => {
    const json = JSON.stringify(starterSemantics())
    expect(json).toContain('"level-4-alpha-light"')
    expect(json).toContain('"heading-4-alpha-dark"')
    expect(json).toContain('"prose-1-link-accent-hover"')
    expect(json).toContain('"surface-color-brand"')
    expect(json).toContain('"button-success-active-bg"')
    expect(json).toContain('"button-primary-text-active-icon"')
    expect(json).toContain('"button-disabled-default-icon"')
    for (const left of [
      'surface-color-copper',
      '"Tag"',
      '"Media"',
      'button-emphasis',
      'button-translucent',
      'button-transparent',
      'outline',
      '"Hero"',
      '"Sizes"',
    ]) {
      expect(json).not.toContain(left)
    }
  })

  it('is seeded for init, with grid primitives worked out from its viewport and base spacing', async () => {
    const { config } = await starterProject()
    expect(config.figma.seed).toEqual({})
    const spec = seedSpecFor(config)!
    expect(spec.collections.map((c) => [c.name, c.seed, c.modes])).toEqual([
      ['Space primitives', true, undefined],
      ['Colours', true, ['Light', 'Dark']],
      ['Fluid tokens', true, ['Min', 'Max']],
      [
        'Layout blocks',
        true,
        [
          'Default',
          'Flush',
          'Flush block',
          'Flush block start',
          'Flush block end',
          'Flush inline',
          'Flush inline start',
          'Flush inline end',
        ],
      ],
    ])
    expect(count(spec, 'Colours')).toBe(240)
    expect(count(spec, 'Fluid tokens')).toBe(74)
    expect(count(spec, 'Layout blocks')).toBe(4)
    // 390px wide with an 18px gutter (S): the same numbers as S58 Marketing's grid.
    expect(valueIn(spec, 'Space primitives', 'Grid/Column count')).toBe(12)
    expect(valueIn(spec, 'Space primitives', 'Grid @min/Whole')).toBe(354)
    expect(valueIn(spec, 'Space primitives', 'Grid @min/Column')).toBe(13)
    expect(valueIn(spec, 'Space primitives', 'Grid @min/Three quarters')).toBe(261)
    expect(valueIn(spec, 'Space primitives', 'Grid @min/Quarter')).toBe(75)
    // 1550px wide with M's gutter at the max viewport.
    const gutter = (1550 - (valueIn(spec, 'Space primitives', 'Grid @max/Whole') as number)) / 2
    const column = valueIn(spec, 'Space primitives', 'Grid @max/Column') as number
    expect(gutter).toBe(30)
    expect(valueIn(spec, 'Space primitives', 'Grid @max/Half')).toBeCloseTo(
      6 * column + 5 * gutter,
      1,
    )
  })

  it('takes the grid columns from the config', async () => {
    const { config } = await starterProject()
    const spec = buildSeedSpec(
      { ...config, figma: { ...config.figma, seed: { gridColumns: 4 } } },
      variablesSpecFor(config),
    )
    expect(valueIn(spec, 'Space primitives', 'Grid/Column count')).toBe(4)
    // A quarter of 4 columns is one column.
    expect(valueIn(spec, 'Space primitives', 'Grid @min/Quarter')).toBe(
      valueIn(spec, 'Space primitives', 'Grid @min/Column'),
    )
  })

  it("fails in the build, not in Figma, when the config doesn't write what the seed points at", async () => {
    const { config } = await starterProject()
    const { layout: _, ...withoutLayout } = config
    expect(() => seedSpecFor(withoutLayout)).toThrow(/Space primitives: Layout @min\/viewport/)
  })

  it("is off unless the config asks for it, as in S58 Marketing's", async () => {
    const { config } = await starterProject()
    const { seed: _, ...figma } = config.figma
    expect(seedSpecFor({ ...config, figma })).toBeUndefined()
  })
})

describe('the Semantics module in Figma', () => {
  async function seeded() {
    const { config, root } = await starterProject()
    const variables = variablesSpecFor(config)
    const seed = seedSpecFor(config)!
    const mock = mockFigma([])
    await run(buildVariablesScript(variables, false, FILE), mock.figma)
    const report = await run(buildSeedScript(seed, false, FILE), mock.figma)
    return { config, root, variables, seed, mock, report }
  }

  it('changes nothing on a dry run', async () => {
    const { config } = await starterProject()
    const mock = mockFigma([])
    const report = await run(buildSeedScript(seedSpecFor(config)!, true, FILE), mock.figma)
    expect(report.created).toContainEqual({
      name: 'Layout blocks',
      value: expect.stringMatching(/^new collection \(Default, Flush, /),
    })
    expect(mock.collections).toHaveLength(0)
  })

  it('creates every collection, mode and variable on a blank file, pointing at the primitives', async () => {
    const { seed, mock, report } = await seeded()
    expect(report.warnings).toEqual([])
    const total = seed.collections.reduce((n, c) => n + c.variables.length, 0)
    expect(
      report.created.filter(
        (c: { value: unknown }) => !/^new (collection|mode)/.test(String(c.value)),
      ),
    ).toHaveLength(total)
    const blocks = mock.collections.find((c) => c.name === 'Layout blocks')!
    expect(blocks.modes).toHaveLength(8)
    expect(mock.valueOf('Colours', 'Typography/level-1-default', 'Light')).toBe(
      '→ primitive/colors/general/black',
    )
    expect(mock.valueOf('Colours', 'Typography/level-1-default', 'Dark')).toBe(
      '→ primitive/colors/general/white',
    )
    expect(mock.valueOf('Colours', 'Surface/Color/surface-color-brand', 'Light')).toBe(
      '→ primitive/colors/brand/ref',
    )
    expect(mock.valueOf('Fluid tokens', 'Grid/Gutter', 'Max')).toBe('→ Base spacing/base-spacing')
    expect(mock.valueOf('Fluid tokens', 'Grid/Column', 'Max')).toBe('→ Grid @max/Column')
    expect(mock.valueOf('Layout blocks', 'Blocks/block-start', 'Flush')).toBe(0)
    expect(mock.valueOf('Layout blocks', 'Blocks/block-start', 'Default')).toBe(
      '→ Blocks/default-block',
    )
    expect(mock.find('Colours', 'Surface/Alpha/surface-alpha-00-default')?.scopes).toEqual([
      'ALL_FILLS',
      'STROKE_COLOR',
    ])
    expect(mock.find('Colours', 'Button/button-primary-default-bg')?.codeSyntax).toEqual({
      WEB: 'color-button-primary-default-bg',
    })
    expect(mock.find('Space primitives', 'Grid @min/Whole')).toMatchObject({
      hiddenFromPublishing: true,
      scopes: [],
    })
  })

  it('never changes what is there: a second run creates nothing, and differences are reported', async () => {
    const { seed, mock } = await seeded()
    const level = mock.find('Colours', 'Typography/level-1-default')!
    const colours = mock.collections.find((c) => c.name === 'Colours')!
    const designed = {
      type: 'VARIABLE_ALIAS',
      id: mock.find('Primitives', 'primitive/colors/brand/10')!.id,
    }
    level.valuesByMode[colours.modes[0].modeId] = designed
    level.scopes = ['TEXT_FILL']

    const report = await run(buildSeedScript(seed, false, FILE), mock.figma)
    expect(report.created).toEqual([])
    expect(report.differs).toEqual([
      {
        name: 'Colours: Typography/level-1-default',
        changes: [
          'Light: another alias (seed: alias to Primitives: primitive/colors/general/black)',
          'scopes: TEXT_FILL (seed: ALL_FILLS)',
        ],
      },
    ])
    expect(level.valuesByMode[colours.modes[0].modeId]).toBe(designed)
    expect(level.scopes).toEqual(['TEXT_FILL'])
  })

  it('runs after the variables module in the plugin, so a blank file is seeded in one Apply', async () => {
    const { config } = await starterProject()
    const mock = mockFigma([])
    const messages: { type: string; reports?: Record<string, { created: unknown[] }> }[] = []
    const ui = {
      postMessage: (msg: (typeof messages)[number]) => messages.push(msg),
      onmessage: undefined as undefined | ((msg: { type: string }) => Promise<void> | void),
    }
    const code = buildFigmaPlugin(
      { variables: variablesSpecFor(config), seed: seedSpecFor(config) },
      FILE,
    )
    new Function('figma', code)({
      ...inFile(mock.figma),
      ui,
      showUI: () => {},
      closePlugin: () => {},
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(messages[0].reports!.seed.created.length).toBeGreaterThan(300)
    expect(mock.variables).toHaveLength(0)
    await ui.onmessage!({ type: 'apply' })
    expect(messages[1].type).toBe('report')
    expect(mock.find('Colours', 'Forms/form-input-default-border')).toBeDefined()
    expect(mock.valueOf('Fluid tokens', 'Forms/form-global-input-border-width', 'Min')).toBe(
      '→ Border width/1',
    )
  })
})

describe('init, the seed and an export', () => {
  it('build into CSS once the semantics block in tokens.config.ts is uncommented', async () => {
    const { root, seed } = await (async () => {
      const { config, root } = await starterProject()
      return { root, seed: seedSpecFor(config)! }
    })()
    // What the plugin's Export writes from the seeded file: the seed itself, plus the grid
    // primitives in Space primitives (code's own primitives are left out of an export).
    const exported = starterSemantics() as Record<string, unknown>
    const grid = seed.collections.find((c) => c.name === 'Space primitives')!
    const space: Record<string, unknown> = {
      $extensions: { 'com.signal58.collection': { modes: ['Mode 1'], defaultMode: 'Mode 1' } },
    }
    for (const v of grid.variables) {
      let node = space
      const parts = v.name.split('/')
      for (const part of parts.slice(0, -1)) node = (node[part] ??= {}) as Record<string, unknown>
      node[parts[parts.length - 1]] = {
        $type: 'number',
        $value: 'value' in v ? v.value : 0,
        $extensions: { 'com.figma.scopes': [], 'com.figma.hiddenFromPublishing': true },
      }
    }
    // And the font variables the text styles module writes.
    const type = {
      $extensions: { 'com.signal58.collection': { modes: ['Mode 1'], defaultMode: 'Mode 1' } },
      'Font family': {
        Body: { $type: 'string', $value: 'Inter', $extensions: { 'com.figma.scopes': [] } },
      },
    }
    const { $extensions, ...collections } = exported
    const file = path.join(root, 'design-tokens/figma/semantics.tokens.json')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(
      file,
      `${JSON.stringify(
        { $extensions, 'Type primitives': type, 'Space primitives': space, ...collections },
        null,
        2,
      )}\n`,
    )

    const configFile = path.join(root, 'design-tokens/tokens.config.ts')
    const lines = fs.readFileSync(configFile, 'utf8').split('\n')
    const uncomment = (from: string, to: string) => {
      const start = lines.indexOf(from)
      const end = lines.indexOf(to, start)
      expect(start).toBeGreaterThan(-1)
      expect(end).toBeGreaterThan(start)
      for (let i = start; i <= end; i++) lines[i] = lines[i].replace('//   ', '')
    }
    uncomment('    //   semantics: {', '    //   },')
    uncomment(
      "      //   { destination: 'src/styles/tokens/_color-semantic.scss', format: 's58/scss/semantic-colours',",
      "      //   { destination: 'src/styles/tokens/_semantic.scss', format: 's58/scss/semantics' },",
    )
    fs.writeFileSync(configFile, lines.join('\n'))

    const config = await loadTokensConfig(configFile, { fresh: true })
    for (const { destination, output } of [
      ...dtcgFiles(config),
      ...(await builtFiles(config, root)),
    ]) {
      fs.mkdirSync(path.dirname(path.join(root, destination)), { recursive: true })
      fs.writeFileSync(path.join(root, destination), output)
    }
    expect(await checkTokens(config, root)).toEqual({ problems: [], notes: [] })

    const colours = fs.readFileSync(
      path.join(root, 'src/styles/tokens/_color-semantic.scss'),
      'utf8',
    )
    expect(colours).toMatch(/--color-level-1-default: var\(--_primitive-color-general-black\b/)
    expect(colours).toMatch(/--color-surface-color-brand: var\(--_primitive-color-brand-ref\b/)
    expect(colours).toContain('--color-heading-1-default: var(--color-level-1-default);')
    const semantic = fs.readFileSync(path.join(root, 'src/styles/tokens/_semantic.scss'), 'utf8')
    expect(semantic).toContain('--layout-block-default-block:')
    expect(semantic).toContain('--border-width-1:')
    expect(semantic).not.toContain('grid')
  })
})
