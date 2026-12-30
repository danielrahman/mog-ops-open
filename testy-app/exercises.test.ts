import { expect, test } from 'bun:test';
import { EXERCISES, findExercise } from './spec/exercises.ts';
import { exerciseView } from './lib/exercises.ts';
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
