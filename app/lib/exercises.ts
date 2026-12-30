import type { Result } from '../app.contract.d.ts';
import { EXERCISES, exerciseKey, findExercise, inLibrary } from '../spec/exercises.ts';
import { GROUPS, LIBRARY, TOOLS } from '../spec/library.ts';
import { fitsGear, gearOf, groupLabel, groupOf, type Gear } from '../spec/profile.ts';

// The illustrated pair (assets/cviky/<stem>.png and <stem>-2.png) and a short cue for each exercise. A blank stem means
// the set has no matching apparatus or motion.
const guides: Record<string, [stem: string, cue: string]> = {
  'Skull Crusher': ['EZ-Bar_Skullcrusher', 'Lehni si na lavici a drž osu nad rameny. Pomalu ohýbej lokty a spusť osu kousek za hlavu. Bez švihu paže narovnej.'],
  'EZ-Bar Curl': ['EZ-Bar_Curl', 'Uchop lomenou osu podhmatem. Lokty nech u boků a zvedej osu bez záklonu. Zapisuj celkovou váhu včetně osy.'],
  'Smith Machine Incline Bench Press': ['Smith_Machine_Incline_Bench_Press', 'Nastav zarážky a lavici tak, aby osa mířila na horní část hrudi. S opřenými lopatkami vytlač osu vzhůru. Odpor stroje počítej jen jednou.'],
  'Incline Dumbbell Curl': ['Incline_Dumbbell_Curl', 'Opři záda o šikmou lavici. Paže nech viset, pokrčuj lokty bez pohybu ramen a kontrolovaně spusť činky.'],
  'Reverse Hyperextension': ['Reverse_Hyperextension', 'Opři trup, dlaněmi se přidrž a plynule zvedej nohy pohybem v kyčlích. Konči v linii trupu, bez záklonu v bedrech.'],
  'Incline Treadmill Walk': ['Walking_Treadmill', 'Začni pomalu. Zvyšuj sklon, jen dokud zvládneš vzpřímenou chůzi bez opírání o madla a mluvení v celých větách.'],
  'Cable Lateral Raise': ['Standing_Low-Pulley_Deltoid_Raise', 'Stůj bokem ke spodní kladce. Vzdálenější rukou zvedej madlo do strany do výšky ramene. Bez švihu pomalu dolů.'],
  'Chest Press': ['Machine_Bench_Press', 'Nastav madla do výšky středu hrudníku. Opři záda, vytlač madla před sebe a pomalu je vrať.'],
  'Chest-Supported Row': ['Dumbbell_Incline_Row', 'Opři hrudník o šikmou lavici. Přitáhni lokty k bokům, pak ruce pomalu spusť. Hrudník zůstává na lavici.'],
  'Leg Press': ['Leg_Press', 'Opři celá chodidla o desku. Pouštěj ji k sobě jen tak hluboko, aby pánev zůstala na opěrce. Kolena veď ve směru špiček.'],
  'Lateral Raise': ['Side_Lateral_Raise', 'S mírně pokrčenými lokty zvedej činky do stran zhruba do výšky ramen. Spouštěj je bez švihu.'],
  'Biceps Curl': ['Dumbbell_Bicep_Curl', 'Lokty nech u těla. Zvedni jednoručky k ramenům, dlaně otoč k ramenům a pomalu narovnej paže.'],
  'Triceps Pushdown': ['Triceps_Pushdown_-_Rope_Attachment', 'Drž lokty u boků a stlač lano dolů až k narovnání paží. Vracej ho pomalu, nadloktí nech na místě.'],
  'Cable Crunch': ['Cable_Crunch', 'Klekni si před horní kladku a drž lano u hlavy. Přibliž žebra k pánvi a pomalu se narovnej. Boky nech na místě.'],
  'Lat Pulldown': ['kladka-t', 'Zajisti stehna pod opěrkou. Táhni lokty dolů a tyč k horní části hrudníku. Vrať ji bez rozhoupání trupu.'],
  'Incline Dumbbell Press': ['sikma-t', 'Na mírně šikmé lavici opři chodidla o zem. Zvedni činky nad hrudník a pomalu je spusť, zápěstí drž nad lokty.'],
  'Romanian Deadlift': ['rdl-t', 'V plánu držíš jednoručky, obrázek ukazuje stejný pohyb s osou. Lehce pokrč kolena, posouvej boky dozadu a veď činky těsně u stehen. S rovnými zády se vrať do stoje.'],
  'Shoulder Press': ['ramena-t', 'Nastav sed tak, aby madla začínala u ramen. S opřenými zády je vytlač nad hlavu a pomalu spusť. Neprohýbej se v bedrech.'],
  'Reverse Pec Deck': ['zadni-t', 'Opři hrudník o stroj. S lehce pokrčenými lokty rozevři paže do stran a pomalu je vrať. Ramena nech dole.'],
  'Standing Calf Raise': ['vypony-t', 'Ve stoji se přidrž opory. Zvedni paty, nahoře se na chvíli zastav a pomalu paty spusť bez odrazu.'],
  'Seated Leg Curl': ['Seated_Leg_Curl', 'Srovnej kolena s osou stroje. Přitáhni paty pod sedadlo a pomalu je vrať. Pánev drž na sedadle.'],
  'Pull-up': ['Pullups', 'Chyť hrazdu nadhmatem. Táhni lokty k bokům, dokud není brada nad hrazdou. Plynule se spusť bez švihu.'],
  'Bench Press': ['Barbell_Bench_Press', 'Lopatky opři o lavici a chodidla o zem. Spusť osu ke středu hrudníku a vytlač ji nahoru bez odrazu. Použij zarážky nebo dopomoc.'],
  'GHD Sit-up': ['', 'Zajisti chodidla a sedni si tak, aby se kyčle mohly volně ohýbat. Začni krátkým pohybem dozadu a plynule se vrať do sedu. Rozsah zvětšuj postupně.'],
  'Lever Row': ['Leverage_Iso_Row', 'Opři hrudník o podložku stroje. Přitáhni madla k žebrům a pomalu paže natáhni. Neodrážej se trupem.'],
  'Dip': ['Parallel_Bar_Dip', 'Ve vzporu drž ramena dole. Pokrč lokty směrem dozadu, spusť se jen do pohodlné hloubky a vytlač se zpět bez zhoupnutí.'],
  'Cable Hammer Curl': ['Cable_Hammer_Curls_-_Rope_Attachment', 'Uchop lano spodní kladky dlaněmi proti sobě. S lokty u boků zvedni konce lana k ramenům a pomalu je spusť.'],
  'Hanging Leg Raise': ['Hanging_Leg_Raise', 'Z klidného visu zvedni natažené nohy před sebe a lehce podsaď pánev. Spouštěj je pomalu, aby ses nerozhoupal.'],
  'Dumbbell Bench Press': ['Dumbbell_Bench_Press', 'Na rovné lavici drž chodidla na zemi a lopatky opřené. Spusť činky po stranách hrudníku a vytlač je zpět nad něj.'],
  'Seated Cable Row': ['Seated_Cable_Rows', 'Sedni si vzpřímeně s lehce pokrčenými koleny. Přitáhni madlo k břichu a pomalu ho vrať bez záklonu.'],
  'Hack Squat': ['Hack_Squat', 'Opři záda i pánev o stroj. S chodidly na desce klesej do dřepu, kolena veď ve směru špiček. Vytlač se vzhůru.'],
  'Machine Lateral Raise': ['', 'Srovnej ramena s osou stroje. Lokty tlač do opěrek a zvedej paže do stran přibližně do výšky ramen. Pomalu je vrať.'],
  'Cable Curl': ['Standing_Biceps_Cable_Curl', 'Chyť tyč spodní kladky podhmatem. Zvedni ji k ramenům a kontrolovaně spusť, lokty nech u boků.'],
  'Machine Dip': ['Dip_Machine', 'Opři záda, lokty nech u těla. Stlač madla dolů a pomalu je vrať bez zvedání ramen.'],
  'Machine Crunch': ['Ab_Crunch_Machine', 'Opři se o podložky a stáhni žebra směrem k pánvi. Pomalu se narovnej a nepomáhej si tahem rukou.'],
  'Assisted Pull-up': ['', 'Nastav dopomoc a opři kolena o plošinu podle pokynů stroje. Táhni lokty k bokům a pomalu se spusť bez odrazu.'],
  'Incline Chest Press': ['Leverage_Incline_Chest_Press', 'Nastav madla u horní části hrudníku. S opřenými zády je vytlač šikmo vzhůru a kontrolovaně vrať.'],
  'Back Extension': ['Hyperextensions_Back_Extensions', 'Okraj opěrky měj pod kyčlemi. Předkloň se v kyčlích s rovnými zády. Vrať se jen do linie nohou.'],
  'Neutral-Grip Dumbbell Press': ['Standing_Palms-In_Dumbbell_Press', 'Drž činky u ramen dlaněmi proti sobě. Vytlač je nad hlavu a pomalu vrať. Trup drž pevný.'],
  'Chest-Supported Reverse Fly': ['Dumbbell_Lying_Rear_Lateral_Raise', 'S hrudníkem na šikmé lavici rozevři paže do stran. Lokty drž mírně pokrčené a činky pomalu spusť.'],
  'Leg Press Calf Raise': ['Calf_Press_On_The_Leg_Press_Machine', 'Opři přední část chodidel o desku, kolena lehce povol. Pohybem v kotnících vytlač desku a pomalu ji vrať.'],
  'Lying Leg Curl': ['Lying_Leg_Curls', 'Vleže na břiše srovnej kolena s osou stroje. Přitáhni paty k hýždím a pomalu je spusť, pánev nech opřenou.'],
  'Chin-up': ['Chin-Up', 'Chyť hrazdu podhmatem zhruba na šířku ramen. Přitáhni bradu nad hrazdu a plynule se spusť bez švihu.'],
  'Hammer Curl': ['Hammer_Curls', 'Drž jednoručky dlaněmi proti sobě. Bez otáčení zápěstí je zvedni k ramenům a pomalu je spusť.'],
  'Dumbbell Shoulder Press': ['Dumbbell_Shoulder_Press', 'Drž činky u ramen, zápěstí nad lokty. Vytlač je nad hlavu a pomalu vrať bez prohnutí v bedrech.'],
  'Machine Biceps Curl': ['Machine_Bicep_Curl', 'Opři nadloktí o podložku, lokty srovnej s osou stroje. Zvedni madla k ramenům a kontrolovaně je spusť.'],
  'Barbell Curl': ['Barbell_Curl', 'Drž osu podhmatem a lokty u boků. Zvedni ji k ramenům a pomalu spusť bez záklonu.'],
  'Barbell Romanian Deadlift': ['rdl-t', 'S lehce pokrčenými koleny posouvej boky dozadu. Veď osu podél nohou, záda drž rovně a pohybem kyčlí se narovnej.'],
  'Deadlift': ['Barbell_Deadlift', 'Postav se k ose tak, aby byla nad středem chodidel. Zpevni trup, zatlač chodidly do země a veď osu těsně podél nohou do stoje. Kontrolovaně ji polož.'],
  'Decline Crunch': ['Decline_Crunch', 'Zajisti nohy na šikmé lavici. Přibliž žebra k pánvi, odlep lopatky od opěrky a pomalu je polož zpět.'],
  'Seated Calf Raise': ['Seated_Calf_Raise', 'Opři přední část chodidel o stupínek a stehna pod opěrku. Zvedni paty a plynule je spusť bez odrazu.'],
  'One-Arm Dumbbell Row': ['One-Arm_Dumbbell_Row', 'Opři se volnou rukou o lavici. Přitáhni činku k boku bez otáčení trupu a pomalu ji spusť. Vystřídej strany.'],
  'Incline Bench Press': ['Barbell_Incline_Bench_Press_-_Medium_Grip', 'Na šikmé lavici spusť osu k horní části hrudníku a vytlač ji zpět bez odrazu. Použij zarážky nebo dopomoc.'],
  'Hanging Knee Raise': ['', 'Z klidného visu přitáhni pokrčená kolena k hrudníku a lehce podsaď pánev. Spusť nohy bez zhoupnutí.'],
  'Barbell Squat': ['Barbell_Squat', 'Osu polož na horní část zad, chodidla dej zhruba na šířku ramen. Klesej, dokud udržíš rovná záda, kolena veď ve směru špiček. Použij zarážky.'],
  'Hip Thrust': ['Barbell_Hip_Thrust', 'Lopatky opři o hranu lavice, osu polož přes pánev na podložku. Zatlač paty do země a zvedni boky do roviny s trupem, bez záklonu v bedrech.'],
  'Goblet Squat': ['Goblet_Squat', 'Drž jednoručku svisle u hrudi. Klesej mezi kolena s rovnými zády a celými chodidly se vytlač zpět.'],
  'Dumbbell Lunge': ['Dumbbell_Lunges', 'S jednoručkami podél těla vykroč a spusť zadní koleno těsně nad zem. Odraž se přední nohou zpět a vystřídej strany.'],
  'Dumbbell Floor Press': ['Dumbbell_Floor_Press', 'Lehni si na zem s pokrčenými koleny. Spusť činky, až se nadloktí lehce dotkne země, a vytlač je nad hrudník.'],
  'Bent-Over Dumbbell Row': ['Bent_Over_Two-Dumbbell_Row', 'Předkloň se v kyčlích s rovnými zády. Přitáhni obě činky k bokům a pomalu je spusť bez pohybu trupu.'],
  'Dumbbell Triceps Extension': ['Standing_Dumbbell_Triceps_Extension', 'Drž jednu činku oběma rukama nad hlavou. Lokty nech u hlavy, spusť činku za ni a narovnej paže.'],
  'Dumbbell Calf Raise': ['Standing_Dumbbell_Calf_Raise', 'S jednoručkami podél těla zvedni paty, nahoře se na chvíli zastav a pomalu je spusť.'],
  'Push-up': ['Pushups', 'Ruce o něco šíř než ramena, tělo v jedné linii. Spusť hrudník k zemi a vytlač se bez prohnutí v bedrech.'],
  'Incline Push-up': ['Incline_Push-Up', 'Ruce opři o lavici nebo stůl. Čím vyšší opora, tím lehčí klik. Tělo drž v jedné linii.'],
  'Close-Grip Push-up': ['Push-Ups_-_Close_Triceps_Position', 'Ruce dej pod hrudník blízko sebe a lokty veď podél těla. Když je to moc těžké, opři kolena.'],
  'Bodyweight Squat': ['Bodyweight_Squat', 'Chodidla zhruba na šířku ramen. Sedni si dolů a dozadu, paty nech na zemi, kolena veď ve směru špiček.'],
  'Split Squat': ['Split_Squats', 'Zůstaň v rozkročení, jedna noha vepředu. Spusť zadní koleno k zemi a vytlač se přední nohou. Pak vystřídej strany.'],
  'Glute Bridge': ['Butt_Lift_Bridge', 'Vleže pokrč kolena a zatlač paty do země. Zvedni pánev do roviny s trupem, nahoře stáhni hýždě a pomalu se vrať.'],
  'Single-Leg Glute Bridge': ['Single_Leg_Glute_Bridge', 'Jako most, ale jednu nohu drž ve vzduchu. Pánev zvedej rovně, bez vytáčení do strany. Pak vystřídej.'],
  'Inverted Row': ['Inverted_Row', 'Lehni si pod nízkou hrazdu a chyť ji na šířku ramen. S tělem v jedné linii přitáhni hrudník k hrazdě a pomalu se spusť.'],
  'Superman': ['Superman', 'Lehni si na břicho a natáhni ruce před sebe. Zvedni hrudník i nohy jen kousek nad zem, chvíli vydrž a polož je.'],
  'Bench Dip': ['Bench_Dips', 'Opři ruce o hranu lavice za sebou. Spusť se, dokud je to v ramenou příjemné, a narovnej paže. Pokrčená kolena cvik ulehčí.'],
  'Crunch': ['Crunches', 'Vleže pokrč kolena. Přibliž žebra k pánvi, odlep lopatky od země a pomalu je polož. Netahej se za hlavu.'],
  'Reverse Crunch': ['Reverse_Crunch', 'Vleže přitáhni kolena k hrudníku a lehce odlep pánev od země. Nohy vracej pomalu, bedra nech u země.'],
  'Dead Bug': ['Dead_Bug', 'Vleže tlač bedra do země. Spusť pomalu opačnou ruku a nohu, vrať je zpět a vystřídej strany.'],
};

export function exerciseView(raw: string) {
  const match = findExercise(raw);
  const [stem, technique] = (match && guides[match.name]) ?? ['', inLibrary(raw)?.cue ?? ''];
  const path = stem && `assets/cviky/${stem}`;
  return {
    photoKey: exerciseKey(match?.name ?? raw),
    name: match?.name ?? raw,
    cs: match?.cs ?? '',
    preview: path && `${path}.png`,
    thumb: path && `${path}.png`,
    finish: path && `${path}-2.png`,
    technique,
  };
}

/** The 75 exercises whose pictures the app carries. */
export const guideNames = (): string[] => EXERCISES.map((e) => e.name).filter((name) => guides[name]).sort();

// ---------- the whole library ----------

type Found = Result<'searchExercises'>;
interface Entry { name: string; group: string; tool: string; timed: boolean; text: string }

const fold = (text: string) => exerciseKey(text);
let entries: Entry[] | null = null;

/** The 75 first, then the library by its Czech names. Built when somebody first searches. */
function all(): Entry[] {
  if (entries) return entries;
  const own = guideNames().map((name) => findExercise(name)!);
  const hand = { bodyweight: TOOLS.body, dumbbells: TOOLS.dumbbell, gym: '' };
  entries = [
    ...own.map((e) => ({ e, group: groupOf(e.name) ?? 'cardio', tool: hand[gearOf(e.name)] })),
    ...LIBRARY.map((e) => ({ e, group: e.group as string, tool: TOOLS[e.tool] })),
  ].map(({ e, group, tool }) => ({
    name: e.name, group, tool, timed: e.step === 0,
    // Czech name first: where a word stands decides the order.
    text: [e.cs, e.name, e.full, ...e.aliases, tool].map(fold).join(' | '),
  }));
  return entries;
}

/** Lower is better: the name starts with the words, a word does, or they are somewhere inside. */
function rank(text: string, words: string[]): number {
  if (text.startsWith(words.join(' '))) return 0;
  return words.every((w) => text.startsWith(w) || text.includes(` ${w}`)) ? 1 : 2;
}

/**
 * Exercises by words, muscle and equipment. `plan` leaves out what is not counted in repetitions, `skip` what is already
 * there, and `first` (pictures of the person, also of lifts nobody listed) goes on top.
 */
export function searchExercises(query: string, group: string, gear: string, plan: boolean, skip: readonly string[], first: readonly string[], limit: number): Found {
  const words = fold(query).split(' ').filter(Boolean);
  const pinned = new Set(first);
  const known = new Set(all().map((e) => e.name));
  const extra = first.filter((n) => !known.has(n)).map((name): Entry => ({ name, group: '', tool: '', timed: false, text: fold(name) }));
  const hits = [...extra, ...all()].filter((e) =>
    (group === '' || e.group === group) && !(plan && e.timed) && !skip.includes(e.name)
    && (gear === '' || fitsGear(e.name, gear as Gear)) && words.every((w) => e.text.includes(w)));
  const order = hits.map((e, at) => ({ e, at, by: (pinned.has(e.name) ? 0 : 10) + (words.length ? rank(e.text, words) : 0) }));
  order.sort((a, b) => a.by - b.by || a.at - b.at);
  const groups = Object.entries(GROUPS).filter(([id]) => !plan || (id !== 'cardio' && id !== 'stretch')).map(([id, label]) => ({ id, label }));
  return {
    groups: [{ id: 'vse', label: 'Vše' }, ...groups],
    total: hits.length,
    rows: order.slice(0, limit).map(({ e }) => {
      const v = exerciseView(e.name);
      return { ...v, cs: v.cs || v.name, meta: [groupLabel(e.name), e.tool].filter(Boolean).join(' · '), drawn: v.preview !== '' || (inLibrary(e.name)?.art ?? false) };
    }),
  };
}
