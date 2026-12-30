// The big exercise library: everything from Free Exercise DB that the 75 exercises in exercises.ts do not cover, with
// Czech names and cues. The rows are in library-rows.ts, one line each. Pictures are drawn by Fud AI and come through the
// server on demand (GET /v1/exercise-art/:id/:pose).
import type { ExerciseDef } from './exercises.ts';
import type { Muscle } from './profile.ts';
import { ROWS } from './library-rows.ts';

export type Tool = 'body' | 'dumbbell' | 'barbell' | 'ez' | 'cable' | 'machine' | 'kettlebell' | 'band' | 'medicine' | 'ball' | 'roller' | 'other';
/** What an exercise trains. The last four are only in the library, a plan template does not use them. */
export type Group = Muscle | 'forearms' | 'neck' | 'cardio' | 'stretch';
/** id in Free Exercise DB, English name, Czech name, other Czech names (split by |), group, tool, has pictures (1), cue. */
export type Row = readonly [id: string, name: string, cs: string, aliases: string, group: Group, tool: Tool, art: 0 | 1, cue: string];

export interface LibraryExercise extends ExerciseDef {
  id: string;
  group: Group;
  tool: Tool;
  art: boolean;
  cue: string;
}

export const GROUPS: Record<Group, string> = {
  chest: 'Prsa', back: 'Záda', legs: 'Stehna', hams: 'Zadní stehna a zadek', shoulders: 'Ramena', rear: 'Zadní ramena',
  biceps: 'Biceps', triceps: 'Triceps', forearms: 'Předloktí', calves: 'Lýtka', core: 'Břicho', neck: 'Krk',
  cardio: 'Kardio', stretch: 'Protažení',
};

export const TOOLS: Record<Tool, string> = {
  body: 'Vlastní váha', dumbbell: 'Jednoručky', barbell: 'Velká osa', ez: 'EZ osa', cable: 'Kladka', machine: 'Stroj',
  kettlebell: 'Kettlebell', band: 'Gumy', medicine: 'Medicinbal', ball: 'Velký míč', roller: 'Válec', other: '',
};

const STEP: Partial<Record<Tool, number>> = { kettlebell: 4, medicine: 1 };

export const LIBRARY: LibraryExercise[] = ROWS.map(([id, name, cs, aliases, group, tool, art, cue]) => ({
  id, name, full: name, cs, aliases: aliases ? aliases.split('|') : [], group, tool, art: art === 1, cue,
  // No kilograms for running and stretching, like the treadmill walk.
  step: group === 'cardio' || group === 'stretch' ? 0 : (STEP[tool] ?? 2.5),
  extra: true,
  ...(tool === 'body' ? { body: true } : {}),
}));
