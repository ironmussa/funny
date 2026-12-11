/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: domain-service
 * @domain layer: domain
 *
 * Parses and validates `.funny/factory.yaml` text (openspec
 * factory-definition-and-measurement, D2). Pure: no I/O, no database.
 */

import {
  validateFactoryDefinition,
  type FactoryDefinitionParseResult,
} from '@funny/shared/contracts/factory-definition';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';

const yamlMappingSchema = z.record(z.string(), z.unknown()).nullable().optional();

export function parseFactoryDefinitionYaml(content: string): FactoryDefinitionParseResult {
  let raw: unknown;
  try {
    raw = parseYaml(content);
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    return { ok: false, errors: [`Invalid YAML: ${message}`] };
  }
  const mapping = yamlMappingSchema.safeParse(raw);
  if (!mapping.success) {
    return { ok: false, errors: ['Expected a YAML mapping at the root of .funny/factory.yaml'] };
  }
  return validateFactoryDefinition(mapping.data);
}
