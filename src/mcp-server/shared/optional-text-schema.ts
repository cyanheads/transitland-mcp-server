/** @fileoverview Normalize optional Transitland tool fields before filter selection. */
import { z } from '@cyanheads/mcp-ts-core';

/** Form clients send unused fields as blank strings. */
export const optionalTextSchema = z
  .string()
  .trim()
  .transform((value) => value || undefined)
  .optional();
