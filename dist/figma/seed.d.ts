import type { TokensConfig } from '../config.js';
import { type FileGuard } from './inline.js';
import type { VariablesSpec } from './variables.js';
/** Where the seed lives in the package (src/init or dist/init). */
export declare const STARTER_SEMANTICS_FILE: string;
export interface SeedConfig {
    /** The grid's columns. Default 12. */
    gridColumns?: number;
}
export declare function checkSeedConfig(seed: SeedConfig | undefined): void;
type Json = Record<string, unknown>;
type Collection = VariablesSpec['collections'][number];
/** The seed file as the variables module's collections, in the file's order. */
export declare function seedCollections(tokens: Json): Collection[];
/**
 * The grid primitives, Figma only: at each viewport the gutter is the seed's `Grid/Gutter` (the
 * base spacing), the margins are a gutter each, and the columns share what's left.
 */
export declare function gridPrimitives(config: TokensConfig, seed: readonly Collection[], code: readonly Collection[]): Collection;
/** The seed file, as the package ships it. */
export declare function starterSemantics(): Json;
/**
 * The Semantics module's spec: the seed plus the grid primitives. Every alias must point at a
 * variable the seed, the grid or the variables module (`code`) writes, so a renamed collection or
 * group in the project's config fails here, not in Figma.
 */
export declare function buildSeedSpec(config: TokensConfig, code: VariablesSpec, tokens?: Json): VariablesSpec;
/** The use_figma script for the seed. */
export declare function buildSeedScript(spec: VariablesSpec, dryRun: boolean, guard: FileGuard): string;
export {};
