import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import type { ProjectConfig } from './config.js';

/**
 * Studio layout (flow v2): one ROOT folder per game.
 *
 *   ROOT/
 *     Project/                 git repo: .claude, skills, docs, design, tools, UNITY_PROJECT_<NAME>/
 *     Modeling/3D/             Blender sources (Blender/), exports for Unity (Export/), turnaround renders (Previews/)
 *     Modeling/Animation/      rigs and clips, same three folders
 *     Modeling/References/     reference images every model is built from
 *     UI-UX/Demo UI/           screen mockups (PNG)
 *     UI-UX/Details/           per-screen specs: states, sizes, assets
 *     Screenshots/             playthrough/ (milestone gate) and tasks/<WP>/ (task evidence)
 *     Reports/                 CHANGES.md, history.jsonl and one file per step (checks/, setup/, cto/, milestones/)
 *     .studio/                 the studio's runtime for this game: layout.json, _flows/<id>/ (flow copy + local config), worktrees/
 *     ai-studio/               (optional) the tool itself may live here too; it is never part of the game
 *
 * Pure path arithmetic plus a small detector. Nothing here writes to disk.
 */
export type ProjectLayout = NonNullable<ProjectConfig['layout']>;

export const STUDIO_DIR = '.studio';
export const LAYOUT_MARKER = 'layout.json';

export interface LayoutPaths {
  root: string;
  /** The git repo. */
  project: string;
  /** The Unity project folder inside the repo (absolute), when the game uses one. */
  unity: string | null;
  /** The same, relative to the repo with forward slashes (what diffs and globs see). */
  unityRel: string | null;
  modeling: string; model3d: string; animation: string; references: string;
  uiux: string; uiDemo: string; uiDetails: string;
  screenshots: string; playthroughShots: string; taskShots: string;
  reports: string;
  studio: string; flows: string; flow: (id: string) => string; worktrees: string; marker: string;
}

export function layoutPaths(l: ProjectLayout): LayoutPaths {
  const root = path.resolve(l.root);
  const at = (...p: string[]) => path.join(root, ...p);
  const project = at(l.project ?? 'Project');
  const modeling = at(l.modeling ?? 'Modeling');
  const uiux = at(l.uiux ?? 'UI-UX');
  const screenshots = at(l.screenshots ?? 'Screenshots');
  const studio = at(STUDIO_DIR);
  return {
    root, project,
    unity: l.unity ? path.join(project, l.unity) : null, unityRel: l.unity ? l.unity.replace(/\\/g, '/') : null,
    modeling, model3d: path.join(modeling, '3D'), animation: path.join(modeling, 'Animation'), references: path.join(modeling, 'References'),
    uiux, uiDemo: path.join(uiux, 'Demo UI'), uiDetails: path.join(uiux, 'Details'),
    screenshots, playthroughShots: path.join(screenshots, 'playthrough'), taskShots: path.join(screenshots, 'tasks'),
    reports: at(l.reports ?? 'Reports'),
    studio, flows: path.join(studio, '_flows'), flow: (id) => path.join(studio, '_flows', id), worktrees: path.join(studio, 'worktrees'),
    marker: path.join(studio, LAYOUT_MARKER),
  };
}

/** Unity folder name for a game: "Gem Dig 2" -> UNITY_PROJECT_GEM_DIG_2. */
export function unityDirName(name: string): string {
  const s = name.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
  return 'UNITY_PROJECT_' + (s || 'GAME');
}

/** Every folder the scaffold creates, relative to ROOT, in creation order. Nothing else is created. */
export function layoutDirs(l: ProjectLayout): string[] {
  const p = layoutPaths(l);
  const rel = (abs: string) => path.relative(p.root, abs);
  return [p.project, p.modeling, path.join(p.model3d, 'Blender'), path.join(p.model3d, 'Export'), path.join(p.model3d, 'Previews'),
    path.join(p.animation, 'Blender'), path.join(p.animation, 'Export'), path.join(p.animation, 'Previews'), p.references,
    p.uiux, p.uiDemo, p.uiDetails, p.screenshots, p.playthroughShots, p.taskShots, p.reports, p.studio].map(rel);
}

/** Where a project's reports go: ROOT/Reports for a layout project, else null (the studio's ${DATA}\reports\<id>). */
export function reportsDirOf(project: Pick<ProjectConfig, 'layout'>): string | null {
  return project.layout ? layoutPaths(project.layout).reports : null;
}

/**
 * Paths that must run the QA test command when a change touches them. Explicit `flow.testPaths` wins; else the Unity folder
 * (layout.unity, or the only UNITY_PROJECT_* / Unity_Project_* folder found in the repo); else everything.
 */
export function testPathsOf(project: Pick<ProjectConfig, 'layout' | 'flow' | 'repo'>, list: (dir: string) => string[] = safeList): string[] {
  if (project.flow?.testPaths?.length) return project.flow.testPaths;
  if (project.layout?.unity) return [project.layout.unity.replace(/\\/g, '/') + '/**'];
  const unity = list(project.repo).filter((n) => /^unity_project_/i.test(n));
  return unity.length === 1 ? [unity[0] + '/**'] : ['**'];
}
function safeList(dir: string): string[] { try { return existsSync(dir) ? readdirSync(dir) : []; } catch { return []; } }

/** The flow folder of a project: ROOT/.studio/_flows/<id> for a layout project, else ${PROJECTS}/_flows/<id>. */
export function flowDirOf(project: Pick<ProjectConfig, 'id' | 'layout'>, projectsRoot: string): string {
  return project.layout ? layoutPaths(project.layout).flow(project.id) : path.join(projectsRoot, '_flows', project.id);
}

/** Folders and their purpose, for docs, the console and the README the scaffold writes. */
export const LAYOUT_GUIDE: { path: string; owner: string; purpose: string }[] = [
  { path: 'Project/', owner: 'all', purpose: 'Git repo. Agents work only in their task worktree of it.' },
  { path: 'Project/UNITY_PROJECT_<NAME>/', owner: 'engineering, tech-art, qa', purpose: 'The Unity project. Game code, scenes, prefabs, imported art.' },
  { path: 'Project/design/', owner: 'client, CTO', purpose: 'MASTER_BRIEF.md, gdd/GDD.md, PRODUCTION_METHOD.md, REVIEW_RUBRIC.md, REFERENCE.md.' },
  { path: 'Project/docs/', owner: 'studio', purpose: 'Folder map, Unity standards, one contract per department. Not a place for reports.' },
  { path: 'Project/skills/', owner: 'studio', purpose: 'Skills per department (copied from the studio, pinned).' },
  { path: 'Project/.claude/', owner: 'studio', purpose: 'Claude Code settings and role agents.' },
  { path: 'Project/tools/', owner: 'devops', purpose: 'studio-unity.mjs: test, playthrough and screenshot commands.' },
  { path: 'Modeling/References/', owner: 'art-2d', purpose: 'Reference images (front, side, back, 3/4) every model is built from.' },
  { path: 'Modeling/3D/', owner: 'art-3d', purpose: 'Blender/ sources, Export/ FBX + textures, Previews/ turnaround PNGs.' },
  { path: 'Modeling/Animation/', owner: 'animation', purpose: 'Blender/ rigs and clips, Export/ FBX, Previews/ frame PNGs.' },
  { path: 'UI-UX/Demo UI/', owner: 'art-2d', purpose: 'One mockup PNG per screen and state.' },
  { path: 'UI-UX/Details/', owner: 'art-2d', purpose: 'Per-screen spec: layout, sizes, states, asset list.' },
  { path: 'Screenshots/', owner: 'qa', purpose: 'playthrough/ (milestone gate), tasks/<WP>/ (evidence per task).' },
  { path: 'Reports/', owner: 'studio', purpose: 'History of every step: CHANGES.md, history.jsonl, checks/, setup/, cto/, milestones/.' },
  { path: '.studio/', owner: 'studio', purpose: 'Runtime: flow copy, worktrees, local config. Never edit by hand.' },
];
