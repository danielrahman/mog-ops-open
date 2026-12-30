import { expect, test } from 'bun:test';
import { EXERCISES, findExercise, inLibrary } from './spec/exercises.ts';
import { GROUPS, LIBRARY, TOOLS } from './spec/library.ts';
import { exerciseView, guideNames, searchExercises } from './lib/exercises.ts';
const { ART_DIGESTS } = (await import(`${process.env.MOG_ROOT}/server/src/art-digests.ts`)) as { ART_DIGESTS: Record<string, string> };
import { liftRow, thumbFor, trainingView } from './lib/map.ts';
import type { Training } from './spec/api.ts';
import training from './spec/fixtures/training.json';

test('every canonical name, full name and Czech alias resolves to its own guide', () => {
  const textOnly = ['GHD Sit-up', 'Machine Lateral Raise', 'Assisted Pull-up', 'Hanging Knee Raise'];
  for (const ex of EXERCISES) {
    for (const name of [ex.name, ex.full, ex.cs, ...ex.aliases]) {
      expect(findExercise(name)?.name).toBe(ex.name);
    }
    const row = exerciseView(ex.cs);
    expect(row.name).toBe(ex.name);
    expect(row.technique.length).toBeGreaterThan(0);
    if (textOnly.includes(ex.name)) {
      expect(row.thumb).toBe('');
      expect(row.finish).toBe('');
    } else {
      expect(row.thumb).toMatch(/^assets\/cviky\/.+\.png$/);
      expect(row.finish).toBe(row.thumb.replace('.png', '-2.png'));
    }
  }
});

test('journal aliases select the right equipment, including cable, lever and bodyweight movements', () => {
  for (const [spoken, name, stem] of [
    ['přítahy na pákovém stroji', 'Lever Row', 'Leverage_Iso_Row'],
    ['tlaky na ramena na stroji', 'Shoulder Press', 'ramena-t'],
    ['DIPS', 'Dip', 'Parallel_Bar_Dip'],
    ['bicepsove zdvihy', 'Biceps Curl', 'Dumbbell_Bicep_Curl'],
    ['kladivové zdvihy na kladce', 'Cable Hammer Curl', 'Cable_Hammer_Curls_-_Rope_Attachment'],
    ['Hanging Leg Raises', 'Hanging Leg Raise', 'Hanging_Leg_Raise'],
    ['pull ups', 'Pull-up', 'Pullups'],
    ['tlak na prsa', 'Chest Press', 'Machine_Bench_Press'],
    ['sedy-lehy na GHD', 'GHD Sit-up', ''],
    ['zkracovačky na kladce', 'Cable Crunch', 'Cable_Crunch'],
    ['výpony na leg pressu', 'Leg Press Calf Raise', 'Calf_Press_On_The_Leg_Press_Machine'],
    ['zadní stehna', 'Seated Leg Curl', 'Seated_Leg_Curl'],
  ]) {
    expect(liftRow({ name: spoken, sets: [] })).toMatchObject({ name, thumb: stem ? `assets/cviky/${stem}.png` : '' });
  }
  expect(thumbFor('Reverse Lunge')).toBe('');
  expect(thumbFor('Upright Row')).toBe('');
  expect(thumbFor('Cable Woodchop')).toBe('');
});

test('plan, current plan and workout carry identical technique for older server names', () => {
  const t = structuredClone(training) as Training;
  t.currentPlan = { title: 'Trénink B', exercises: [{ name: 'Horní kladka', target: '2 × 8-12' }] };
  const v = trainingView('', t);
  const expected = exerciseView('Lat Pulldown');
  expect(v.currentPlan[0]).toMatchObject(expected);
  expect(v.plan[0]).toMatchObject(expected);
  expect(v.lifts[0]).toMatchObject(expected);
});

test('a timed treadmill walk has no invented one-rep set', () => {
  const t = structuredClone(training) as Training;
  t.latest!.exercises = [{name:'Incline Treadmill Walk', sets:[{kg:0, reps:1}]}];
  t.latest!.durationMin = 6;
  const v = trainingView('',t);
  expect(v.latestMeta).toBe('1 cvik · 6 min');
  expect(v.lifts[0].sets).toBe('Chůze do kopce');
});

test('every library exercise is found by its English and Czech name, and none takes a name of the 75', () => {
  expect(LIBRARY.length).toBeGreaterThan(800);
  expect(new Set(LIBRARY.map((e) => e.id)).size).toBe(LIBRARY.length);
  expect(new Set(LIBRARY.map((e) => e.cs.toLowerCase())).size).toBe(LIBRARY.length);
  for (const e of LIBRARY) {
    expect(inLibrary(e.name)?.id, e.name).toBe(e.id);
    expect(inLibrary(e.cs)?.id, e.cs).toBe(e.id);
    expect(e.group in GROUPS && e.tool in TOOLS, e.name).toBe(true);
    expect(e.cue.length, e.name).toBeGreaterThan(60);
    // A plan edit is split by "|" and every text in the app uses the short hyphen.
    expect(`${e.name}${e.cs}${e.cue}`, e.name).not.toMatch(/[|\u2010-\u2015\u200b]/);
    expect(exerciseView(e.cs)).toMatchObject({ name: e.name, technique: e.cue, preview: '' });
  }
  for (const e of EXERCISES) expect(findExercise(e.cs)?.name).toBe(e.name);
});

test('an exercise promises a drawing exactly when the server can check it', () => {
  expect(Object.keys(ART_DIGESTS).sort()).toEqual(LIBRARY.filter((e) => e.art).map((e) => e.id).sort());
  for (const digest of Object.values(ART_DIGESTS)) expect(digest).toMatch(/^[0-9a-f]{32}$/);
});

test('search works in Czech without accents and in English, and puts the closest name first', () => {
  const names = (q: string, group = '', gear = '', plan = false, skip: string[] = [], first: string[] = []) =>
    searchExercises(q, group, gear, plan, skip, first, 30).rows.map((r) => r.name);
  expect(names('face pull')[0]).toBe('Face Pull');
  expect(names('pritahy osy v predklonu')).toContain('Bent Over Barbell Row');
  expect(names('bench press')[0]).toBe('Bench Press');
  expect(names('drep')[0]).toBe('Barbell Squat');
  expect(names('kettlebell swing')).toContain('One-Arm Kettlebell Swings');
  expect(names('xyzxyz')).toEqual([]);
  expect(names('', 'neck').length).toBeGreaterThan(2);

  const everything = searchExercises('', '', '', false, [], [], 30);
  expect(everything.total).toBe(EXERCISES.length + LIBRARY.length);
  expect(everything.rows).toHaveLength(30);
  // A plan counts repetitions, so running and stretching stay out of it, and so does what it already has.
  const plan = searchExercises('', '', '', true, ['Bench Press'], [], 2000).rows;
  expect(plan.map((r) => r.name)).not.toContain('Bench Press');
  for (const r of plan) expect(findExercise(r.name)?.step, r.name).toBeGreaterThan(0);
  // Without a gym only dumbbells and bodyweight remain.
  for (const r of searchExercises('', '', 'dumbbells', true, [], [], 2000).rows) expect(r.meta).not.toMatch(/osa|Stroj|Kladka|Kettlebell/);
  // Pictures of the person go first, also of a lift the library does not know.
  expect(names('', '', '', false, [], ['Moje věc', 'Face Pull']).slice(0, 2).sort()).toEqual(['Face Pull', 'Moje věc']);
  expect(guideNames()).toHaveLength(EXERCISES.length);
});
