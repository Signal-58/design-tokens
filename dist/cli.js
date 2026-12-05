/**
 * The s58-tokens command. Run it from the project root; it reads design-tokens/tokens.config.ts
 * (or --config=<file>).
 *
 *   s58-tokens init --name="Acme" --brand=#2F5BEA   # a new project's design-tokens/ folder
 *   s58-tokens generate                               # the DTCG files in design-tokens/generated
 *   s58-tokens build                                  # generate, then every file in build.files,
 *                                                     # the breakpoints and _fluid.scss
 *   s58-tokens check                                  # read only, for CI: exits 1 on problems
 *   s58-tokens palette report                         # contrast, APCA floors, gamut fit
 *   s58-tokens figma plugin [--watch]                 # <plugin dir>/code.js, all modules
 *   s58-tokens figma script variables --dry-run [--collections=Primitives]   # use_figma
 *   s58-tokens figma script seed --dry-run [--collections=Colours]  # the starter semantics
 *   s58-tokens figma script colour-scopes --dry-run
 *   s58-tokens figma script text-styles --dry-run [--roles=heading,default]
 *   s58-tokens figma script code-syntax --dry-run              # names semantics by build.semantics.codeSyntax
 *   s58-tokens figma script export [--collections=Colours]   # the semantics Figma owns, read only
 *   s58-tokens figma script check [--collections=Colours]    # what Export would change, read only
 *   s58-tokens figma diff <result.json>                      # the check's result, as a report
 *   s58-tokens figma pull <result.json>                      # applies it to the pulled file
 *
 * Figma's REST API can't write variables or styles on a Pro plan, so the code runs inside Figma: as
 * the project's development plugin, or through the Figma MCP's use_figma tool.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { codeSyntaxSpecFor, colourScopesSpecFor, DEFAULT_CONFIG_PATH, seedSpecFor, fileGuardFor, loadTokensConfig, textStylesSpecFor, variablesSpecFor, } from './config.js';
import { checkTokens } from './check.js';
import { initProject } from './init/index.js';
import { buildColourScopesScript } from './figma/colour-scopes.js';
import { buildExportScript, buildExportSpec } from './figma/semantics.js';
import { applySemanticsDiff, buildDiffScript, buildDiffSpec, describeDiff, } from './figma/diff.js';
import { isPulled } from './semantics/rules.js';
import { buildCodeSyntaxScript } from './figma/code-syntax.js';
import { pluginManifest } from './figma/manifest.js';
import { buildFigmaPlugin } from './figma/plugin.js';
import { buildSeedScript } from './figma/seed.js';
import { buildTextStylesScript } from './figma/text-styles.js';
import { buildVariablesScript } from './figma/variables.js';
import { paletteReport } from './palette/report.js';
import { builtFiles, dtcgFiles } from './outputs.js';
/** The most code the Figma MCP's use_figma tool accepts in one call. */
const USE_FIGMA_LIMIT = 50_000;
/** The most a use_figma call returns. */
const USE_FIGMA_RETURN_LIMIT = 48_000;
const USAGE = `Usage: s58-tokens [--config=<file>] <command>

  init --name=<project> [--brand=<colour>] [--accent=<colour>] [--neutral=<colour>]
       [--file-key=<key or link>] [--id=<plugin id>] [--out=<dir>] [--force]
                                         Write a new project's design-tokens/ configs
  generate                               Write the DTCG files (design-tokens/generated)
  build                                  Generate, then write every file the config lists
  check                                  Report files out of date with the configs, raw
                                         semantic values and APCA misses (for CI)
  palette report                         Contrast on white and black, APCA floors, gamut fit
  figma plugin [--watch]                 Build the project's Figma plugin (code.js)
  figma script <variables|seed|colour-scopes|code-syntax|text-styles|export|check>
                                         A use_figma script, on stdout. seed creates
                                         the starter semantics that are missing (figma.seed),
                                         after variables. export reads
                                         the semantics Figma owns; save what it returns
                                         as the pulled file (build.semantics.file).
                                         check compares them with that file and returns
                                         only the differences; save what it returns as JSON
      [--dry-run] [--collections=a,b] [--groups=a,b] [--roles=a,b]
  figma diff <result.json>               What check found: added, changed, removed
  figma pull <result.json>               Apply check's result to the pulled file
`;
const option = (args, name) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const list = (value) => (value ? value.split(',') : undefined);
function write(file, contents) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, contents);
    process.stdout.write(`  -> ${file}\n`);
}
async function build(config) {
    for (const { destination, output } of [...dtcgFiles(config), ...(await builtFiles(config))]) {
        write(destination, output);
    }
}
async function check(config) {
    const { problems, notes } = await checkTokens(config);
    for (const note of notes)
        process.stdout.write(`  ${note}\n`);
    if (problems.length) {
        process.stderr.write(`${problems.map((p) => `✗ ${p}`).join('\n')}\n`);
        process.exitCode = 1;
        return;
    }
    process.stdout.write('Tokens are in sync with the configs.\n');
}
const pluginDir = (config) => config.figma.plugin.dir ?? 'design-tokens/figma-plugin';
/**
 * The manifest Figma imports. Written when missing. An existing one is left alone, except that
 * `enablePrivatePluginApi` is added when it's missing, because the file guard needs it.
 */
function ensureManifest(config) {
    const file = path.join(pluginDir(config), 'manifest.json');
    const { name, id } = config.figma.plugin;
    if (fs.existsSync(file)) {
        const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (manifest.name !== name || manifest.id !== id) {
            process.stderr.write(`${file} names the plugin "${manifest.name}" (${manifest.id}); the config says "${name}" (${id}).\n`);
        }
        if (manifest.enablePrivatePluginApi !== true) {
            write(file, `${JSON.stringify({ ...manifest, enablePrivatePluginApi: true }, null, 2)}\n`);
        }
        return;
    }
    write(file, pluginManifest(config.figma.plugin));
}
/** The pulled file's path and text, or undefined when the project doesn't pull semantics yet. */
function pulledFile(config) {
    const semantics = config.build?.semantics;
    if (!isPulled(semantics))
        return undefined;
    const file = semantics.file;
    return { file, text: fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : undefined };
}
function buildPlugin(config) {
    ensureManifest(config);
    const pulled = pulledFile(config);
    if (!config.figma.fileKey) {
        process.stderr.write('figma.fileKey is empty in the token config, so the plugin will refuse to run until it is set.\n');
    }
    const code = buildFigmaPlugin({
        variables: variablesSpecFor(config),
        seed: seedSpecFor(config),
        colourScopes: colourScopesSpecFor(config),
        codeSyntax: codeSyntaxSpecFor(config),
        textStyles: textStylesSpecFor(config),
        export: buildExportSpec(variablesSpecFor(config)),
        // The dry run's comparison with the committed file, when there is one.
        ...(pulled?.text
            ? { diff: buildDiffSpec(variablesSpecFor(config), pulled.text, { paths: true }) }
            : {}),
    }, fileGuardFor(config));
    const file = path.join(pluginDir(config), 'code.js');
    fs.writeFileSync(file, code);
    const time = new Date().toLocaleTimeString('en-GB');
    process.stdout.write(`${time} Wrote ${file}\n`);
}
/** Rebuilds the plugin when a config file changes (and the Figma-side code, in this repository). */
function watchPlugin(configFile, config) {
    const output = path.resolve(pluginDir(config));
    const figmaSource = path.dirname(fileURLToPath(import.meta.url));
    const dirs = [path.dirname(path.resolve(configFile)), path.join(figmaSource, 'figma')];
    let timer;
    const rebuild = () => {
        clearTimeout(timer);
        timer = setTimeout(async () => {
            try {
                buildPlugin(await loadTokensConfig(configFile, { fresh: true }));
            }
            catch (error) {
                process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
            }
        }, 100);
    };
    for (const dir of dirs.filter((d) => fs.existsSync(d))) {
        fs.watch(dir, { recursive: true }, (_event, name) => {
            if (!name || path.resolve(dir, name).startsWith(output))
                return;
            rebuild();
        });
    }
    process.stdout.write(`Watching ${dirs.map((d) => path.relative(process.cwd(), d)).join(', ')}\n`);
}
function script(config, args) {
    const [module] = args;
    const dryRun = args.includes('--dry-run');
    let code;
    if (module === 'variables') {
        const spec = variablesSpecFor(config);
        const names = list(option(args, 'collections'));
        if (names) {
            const unknown = names.filter((n) => !spec.collections.some((c) => c.name === n));
            if (unknown.length)
                throw new Error(`Unknown collections: ${unknown.join(', ')}`);
            spec.collections = spec.collections.filter((c) => names.includes(c.name));
        }
        code = buildVariablesScript(spec, dryRun, fileGuardFor(config));
    }
    else if (module === 'seed') {
        const spec = seedSpecFor(config);
        if (!spec)
            throw new Error('The config seeds no starter semantics (figma.seed).');
        const names = list(option(args, 'collections'));
        if (names) {
            const unknown = names.filter((n) => !spec.collections.some((c) => c.name === n));
            if (unknown.length)
                throw new Error(`Unknown collections: ${unknown.join(', ')}`);
            spec.collections = spec.collections.filter((c) => names.includes(c.name));
        }
        // The seed is larger than use_figma takes in one call: --groups splits a collection by its
        // top-level groups (Typography, Surface, Button…).
        const groups = list(option(args, 'groups'));
        if (groups) {
            spec.collections = spec.collections
                .map((c) => ({
                ...c,
                variables: c.variables.filter((v) => groups.includes(v.name.split('/')[0])),
            }))
                .filter((c) => c.variables.length);
            if (!spec.collections.length)
                throw new Error(`No variables in groups ${groups.join(', ')}`);
        }
        code = buildSeedScript(spec, dryRun, fileGuardFor(config));
    }
    else if (module === 'colour-scopes') {
        const spec = colourScopesSpecFor(config);
        if (!spec)
            throw new Error('The config sets no colourScopes (figmaVariables.colourScopes).');
        code = buildColourScopesScript(spec, dryRun, fileGuardFor(config));
    }
    else if (module === 'text-styles') {
        code = buildTextStylesScript(textStylesSpecFor(config, list(option(args, 'roles'))), dryRun, fileGuardFor(config));
    }
    else if (module === 'code-syntax') {
        const spec = codeSyntaxSpecFor(config);
        if (!spec)
            throw new Error('The config sets no build.semantics.codeSyntax rules.');
        code = buildCodeSyntaxScript(spec, dryRun, fileGuardFor(config));
    }
    else if (module === 'export') {
        code = buildExportScript(buildExportSpec(variablesSpecFor(config), list(option(args, 'collections'))), fileGuardFor(config));
    }
    else if (module === 'check') {
        const pulled = pulledFile(config);
        if (!pulled)
            throw new Error('The config pulls no semantics (build.semantics.file).');
        if (!pulled.text)
            throw new Error(`${pulled.file} is missing. Pull it with the plugin's Export.`);
        code = buildDiffScript(buildDiffSpec(variablesSpecFor(config), pulled.text, {
            collections: list(option(args, 'collections')),
        }), fileGuardFor(config));
    }
    else {
        throw new Error(USAGE);
    }
    if (module === 'check') {
        process.stderr.write(`Save what use_figma returns as JSON, then run s58-tokens figma diff <file> to read it, or figma pull <file> to apply it. It returns at most ${USE_FIGMA_RETURN_LIMIT} bytes: if Figma has more changes than that, check once per collection (--collections=Colours) or use the plugin's Export.\n`);
    }
    if (module === 'export') {
        process.stderr.write(`use_figma returns at most ${USE_FIGMA_RETURN_LIMIT} bytes. If the export is larger, run it once per collection (--collections=Colours), or use the plugin's Export button.\n`);
    }
    if (code.length > USE_FIGMA_LIMIT) {
        process.stderr.write(`The script is ${code.length} characters; use_figma takes ${USE_FIGMA_LIMIT}. ` +
            'Split it: variables with --collections=Primitives, the seed with --collections=Colours --groups=Typography, text styles with --roles=heading,default. Or use the plugin.\n');
    }
    process.stdout.write(code);
}
/** Reads what `figma script check` returned: a report, or (pull) the pulled file updated. */
function diffOrPull(config, sub, args) {
    const [resultFile] = args.filter((a) => !a.startsWith('--'));
    if (!resultFile)
        throw new Error(USAGE);
    const pulled = pulledFile(config);
    if (!pulled?.text)
        throw new Error('There is no pulled file to compare with (build.semantics.file).');
    const diff = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
    const { text, summary } = applySemanticsDiff(pulled.text, diff);
    process.stdout.write(describeDiff(summary, diff.report?.warnings));
    if (sub === 'pull' && text !== pulled.text) {
        write(pulled.file, text);
        process.stdout.write('Next: s58-tokens build, then review the diff.\n');
    }
}
async function main(argv) {
    const configFile = option(argv, 'config') ?? DEFAULT_CONFIG_PATH;
    const args = argv.filter((a) => !a.startsWith('--config='));
    const [command, sub, ...rest] = args;
    if (command === 'init') {
        const written = initProject({
            name: option(argv, 'name') ?? '',
            id: option(argv, 'id'),
            fileKey: option(argv, 'file-key'),
            brand: option(argv, 'brand'),
            accent: option(argv, 'accent'),
            neutral: option(argv, 'neutral'),
            out: option(argv, 'out'),
        }, { force: argv.includes('--force') });
        for (const file of written)
            process.stdout.write(`  -> ${file}\n`);
        process.stdout.write('Next: s58-tokens build, then s58-tokens figma plugin.\n');
        return;
    }
    if (command === 'generate') {
        for (const { destination, output } of dtcgFiles(await loadTokensConfig(configFile))) {
            write(destination, output);
        }
        return;
    }
    if (command === 'check')
        return check(await loadTokensConfig(configFile));
    if (command === 'build')
        return build(await loadTokensConfig(configFile));
    if (command === 'palette' && sub === 'report') {
        const config = await loadTokensConfig(configFile);
        process.stdout.write(`${paletteReport(config.palette)}\n`);
        return;
    }
    if (command === 'figma' && sub === 'plugin') {
        const config = await loadTokensConfig(configFile);
        buildPlugin(config);
        if (rest.includes('--watch'))
            watchPlugin(configFile, config);
        return;
    }
    if (command === 'figma' && sub === 'script')
        return script(await loadTokensConfig(configFile), rest);
    if (command === 'figma' && (sub === 'diff' || sub === 'pull')) {
        return diffOrPull(await loadTokensConfig(configFile), sub, rest);
    }
    process.stderr.write(USAGE);
    process.exitCode = 1;
}
main(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
});
