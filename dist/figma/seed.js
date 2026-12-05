/**
 * The Semantics module: seeds the starter semantics (`src/init/starter-semantics.tokens.json`) into
 * a new project's Figma file. The seed is a trimmed copy of S58 Marketing's semantics, in the
 * export's format, pointing at the names the starter configs write. The module creates the
 * collections, modes and variables that are missing, with their scopes and code syntax. A variable
 * that exists is reported where it differs from the seed, and never changed: once seeded, Figma
 * owns the semantics.
 *
 * The seed's `Grid` tokens point at Figma-only primitives worked out here from the project's own
 * viewport and base spacing, because marketing's numbers only fit marketing's viewport.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkKeys, keysOf } from '../keys.js';
import { figmaScript } from './inline.js';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
/** Where the seed lives in the package (src/init or dist/init). */
export const STARTER_SEMANTICS_FILE = path.join(__dirname, '..', 'init', 'starter-semantics.tokens.json');
const SEED_KEYS = keysOf()('gridColumns');
export function checkSeedConfig(seed) {
    checkKeys('figma.seed', seed, SEED_KEYS);
    const columns = seed?.gridColumns;
    if (columns !== undefined && !(Number.isInteger(columns) && columns >= 2)) {
        throw new Error(`figma.seed.gridColumns must be a whole number of at least 2: ${columns}`);
    }
}
/** Where the grid primitives go, and the fluid token whose two values are the gutter. */
const GRID = {
    collection: 'Space primitives',
    minGroup: 'Grid @min',
    maxGroup: 'Grid @max',
    columnCount: 'Grid/Column count',
    gutter: { collection: 'Fluid tokens', name: 'Grid/Gutter' },
};
/** The fractions of the grid, by name, as parts of the whole. */
const FRACTIONS = [
    ['Three quarters', 3 / 4],
    ['Two thirds', 2 / 3],
    ['Half', 1 / 2],
    ['Third', 1 / 3],
    ['Quarter', 1 / 4],
];
const TYPES = {
    color: 'COLOR',
    number: 'FLOAT',
    string: 'STRING',
    boolean: 'BOOLEAN',
};
const isToken = (node) => typeof node === 'object' && node !== null && '$type' in node;
/** `{Fluid tokens.Space size.Zero}` → the collection and the variable's name. */
function parseReference(value) {
    const match = /^\{([^.{}]+)\.([^{}]+)\}$/.exec(value);
    return match ? { collection: match[1], name: match[2].split('.').join('/') } : undefined;
}
function modeValue(value, type) {
    if (typeof value === 'string') {
        const ref = parseReference(value);
        if (ref)
            return { aliasOf: ref.name, collection: ref.collection };
    }
    if (type === 'COLOR' && typeof value === 'object' && value !== null) {
        const { components, alpha = 1 } = value;
        const [r, g, b] = components;
        return { r, g, b, a: alpha };
    }
    return value;
}
/** The seed file as the variables module's collections, in the file's order. */
export function seedCollections(tokens) {
    const out = [];
    for (const [collectionName, collection] of Object.entries(tokens)) {
        if (collectionName.startsWith('$'))
            continue;
        const tree = collection;
        const info = tree.$extensions['com.signal58.collection'];
        // The default mode first: a new collection's first mode is its default.
        const modes = [info.defaultMode, ...info.modes.filter((m) => m !== info.defaultMode)];
        const variables = [];
        const walk = (node, names) => {
            for (const [key, child] of Object.entries(node)) {
                if (key.startsWith('$'))
                    continue;
                if (!isToken(child)) {
                    walk(child, [...names, key]);
                    continue;
                }
                const type = TYPES[child.$type];
                const ext = (child.$extensions ?? {});
                const byMode = ext['com.signal58.modes'] ?? {
                    [info.defaultMode]: child.$value,
                };
                variables.push({
                    name: [...names, key].join('/'),
                    type,
                    scopes: [...(ext['com.figma.scopes'] ?? [])],
                    ...(ext['com.figma.codeSyntax']
                        ? { codeSyntax: ext['com.figma.codeSyntax'].WEB }
                        : {}),
                    ...(typeof child.$description === 'string' ? { description: child.$description } : {}),
                    ...(ext['com.figma.hiddenFromPublishing'] ? { hidden: true } : {}),
                    modes: Object.fromEntries(Object.entries(byMode).map(([mode, value]) => [mode, modeValue(value, type)])),
                });
            }
        };
        walk(tree, []);
        out.push({ name: collectionName, modes, seed: true, managedGroups: [], variables });
    }
    return out;
}
/** The plain value a variable resolves to in a mode, following aliases through the spec. */
function resolver(collections) {
    // A collection can appear twice (the seed's Fluid tokens and code's), so look up by both names.
    const entries = new Map();
    for (const c of collections) {
        for (const entry of c.variables)
            entries.set(`${c.name}\u0000${entry.name}`, { entry, modes: c.modes });
    }
    const resolve = (collection, name, mode, seen = new Set()) => {
        const key = `${collection}\u0000${name}`;
        if (seen.has(key))
            return undefined;
        seen.add(key);
        const found = entries.get(key);
        if (!found)
            return undefined;
        const { entry, modes } = found;
        let value;
        if ('modes' in entry) {
            value = entry.modes[mode && mode in entry.modes ? mode : (modes?.[0] ?? '')];
        }
        else if ('aliasOf' in entry) {
            value = { aliasOf: entry.aliasOf, collection: entry.aliasCollection };
        }
        else {
            value = entry.value;
        }
        if (typeof value === 'number')
            return value;
        if (value && typeof value === 'object' && 'aliasOf' in value) {
            const target = value.collection ?? collection;
            // A mode carries across collections that have it; a single-mode collection has its default.
            return resolve(target, value.aliasOf, mode, seen);
        }
        return undefined;
    };
    return resolve;
}
const round2 = (n) => Math.round(n * 100) / 100;
/**
 * The grid primitives, Figma only: at each viewport the gutter is the seed's `Grid/Gutter` (the
 * base spacing), the margins are a gutter each, and the columns share what's left.
 */
export function gridPrimitives(config, seed, code) {
    const columns = config.figma.seed?.gridColumns ?? 12;
    const { minWidth, maxWidth } = config.utopia.viewport;
    const resolve = resolver([...seed, ...code]);
    const fluid = config.figmaVariables.fluid.modes;
    const gutterAt = (mode) => {
        const value = resolve(GRID.gutter.collection, GRID.gutter.name, mode);
        if (value === undefined) {
            throw new Error(`The starter semantics' ${GRID.gutter.name} doesn't resolve to a size in the ${mode} mode. ` +
                "It points at the base spacing: add 'Base spacing/base-spacing' to figmaVariables.fluid.namedPairs.");
        }
        return value;
    };
    const float = (name, value) => ({
        name,
        type: 'FLOAT',
        scopes: [],
        hidden: true,
        value: round2(value),
    });
    const at = (group, viewport, gutter) => {
        const whole = viewport - 2 * gutter;
        const column = (whole - (columns - 1) * gutter) / columns;
        const span = (n) => n * column + (n - 1) * gutter;
        return [
            float(`${group}/Whole`, whole),
            ...FRACTIONS.map(([name, part]) => float(`${group}/${name}`, span(Math.round(columns * part)))),
            float(`${group}/Column`, column),
        ];
    };
    return {
        name: GRID.collection,
        seed: true,
        managedGroups: [],
        variables: [
            float(GRID.columnCount, columns),
            ...at(GRID.minGroup, minWidth, gutterAt(fluid.min)),
            ...at(GRID.maxGroup, maxWidth, gutterAt(fluid.max)),
        ],
    };
}
/** The seed file, as the package ships it. */
export function starterSemantics() {
    return JSON.parse(fs.readFileSync(STARTER_SEMANTICS_FILE, 'utf8'));
}
/**
 * The Semantics module's spec: the seed plus the grid primitives. Every alias must point at a
 * variable the seed, the grid or the variables module (`code`) writes, so a renamed collection or
 * group in the project's config fails here, not in Figma.
 */
export function buildSeedSpec(config, code, tokens = starterSemantics()) {
    const seed = seedCollections(tokens);
    const grid = gridPrimitives(config, seed, code.collections);
    const collections = [grid, ...seed];
    const known = new Set([...code.collections, ...collections].flatMap((c) => c.variables.map((v) => `${c.name}\u0000${v.name}`)));
    const missing = new Set();
    for (const c of collections) {
        for (const v of c.variables) {
            const values = 'modes' in v ? Object.values(v.modes) : [];
            for (const value of values) {
                if (value && typeof value === 'object' && 'aliasOf' in value) {
                    const target = value.collection ?? c.name;
                    if (!known.has(`${target}\u0000${value.aliasOf}`)) {
                        missing.add(`${target}: ${value.aliasOf}`);
                    }
                }
            }
        }
    }
    if (missing.size) {
        throw new Error(`The starter semantics point at variables this project's config doesn't write:\n  ${[...missing].join('\n  ')}\n` +
            "They follow the starter configs' names (s58-tokens init). Rename them back, or remove figma.seed.");
    }
    return { ...(code.colorProfile ? { colorProfile: code.colorProfile } : {}), collections };
}
/** The use_figma script for the seed. */
export function buildSeedScript(spec, dryRun, guard) {
    return figmaScript('apply-variables.figma.js', 'applyVariables', spec, dryRun, guard);
}
