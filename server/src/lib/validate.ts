/**
 * validate.ts — validation zod → ApiError 400 (forme `Error` d'openapi).
 */

import { z } from "zod";
import { badRequest } from "./errors.js";

export function parse<T extends z.ZodType>(schema: T, data: unknown): z.infer<T> {
  const result = schema.safeParse(data);
  if (!result.success) {
    const details = result.error.issues.map((i) => ({
      path: i.path.join("."),
      message: i.message,
    }));
    throw badRequest("Requête invalide", details);
  }
  return result.data;
}