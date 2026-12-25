// Festive themes a news post can wear. Staff pick one in the posting form
// ("Giao diện lễ hội"); the value is saved as `theme` in the post.
// To add a festival: add its key here and in .pages.yml, its colours in
// src/styles/festive.css, and its dressing in components/festive/SchoolScene.astro.
export const THEME_KEYS = ['giang-sinh', 'tet'] as const;
export type ThemeKey = (typeof THEME_KEYS)[number];

/** Form value for "no theme". Saved explicitly: the form cannot clear a field it merges. */
export const NO_THEME = 'khong';

export const themeOf = (value?: string): ThemeKey | undefined =>
  THEME_KEYS.find((k) => k === value);

/** Shared name that lets the small scene in a list grow into the one on the post page. */
export const sceneTransition = (slug: string): string => `scene-${slug}`;
