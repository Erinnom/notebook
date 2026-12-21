/**
 * Aides partagées des specs e2e.
 *
 * D18 (2026-12-21) : un compte neuf démarre sur une session VIERGE —
 * GET /api/projects ne crée plus de projet par défaut. Les specs qui
 * s'inscrivent puis cliquent « le premier projet » doivent d'abord en créer
 * un via l'UI (`ensureFirstProject`).
 */

import { expect, type Page } from '@playwright/test';

/**
 * Crée un projet via l'UI du dashboard (bouton « Nouveau projet » → nom →
 * validation) et attend sa présence dans la liste. Le projet est ensuite
 * cliquable comme les autres (D17 : clic → « Sans titre » créé et ouvert).
 */
export async function ensureFirstProject(page: Page, name = 'Projet E2E'): Promise<void> {
  await page.locator('button', { hasText: 'Nouveau projet' }).first().click();
  await page.fill('[data-testid="new-project-name"]', name);
  await page.getByTestId('project-create-submit').click();
  await expect(
    page.locator('[data-testid="project-list"] li', { hasText: name }),
  ).toBeVisible({ timeout: 15_000 });
}