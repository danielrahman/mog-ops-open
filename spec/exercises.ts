// Shared by the training API and Exact, including older Czech workout names. These 75 have their own pictures and cues in
// the app and make up the plans; the rest of the library is in library.ts.
import { LIBRARY, type LibraryExercise } from './library.ts';

export interface ExerciseDef {
  name: string; // short canonical English name used in logs, badges and the app
  full: string; // longer English name
  cs: string; // the Czech name people say, also in the transcription vocabulary (stt.ts)
  aliases: string[]; // Czech and English ways to say it; older Czech names map through these
  step: number; // smallest weight step in kg for "add weight"
  extra?: boolean; // outside the default gym plan, so not in the transcription vocabulary
  body?: boolean; // done with bodyweight: 0 kg is a normal load and more weight is not the next step
}

export const EXERCISES: ExerciseDef[] = [
  { name: "Chest Press", full: "Seated Machine Chest Press", cs: "Tlak na prsa", aliases: ["tlak na prsa", "tlak na prsa vsedě na stroji", "prsa", "tlaky na prsa", "chest press", "machine chest press", "seated chest press", "tlak na prsa na stejném stroji jako v A", "tlaky na prsa na stroji", "tlak na prsa na stroji", "machine bench press"], step: 2.5 },
  { name: "Chest-Supported Row", full: "Chest-Supported Row", cs: "Přítahy s oporou hrudníku", aliases: ["přítahy s oporou hrudníku", "pritahy", "pritah", "veslovani", "row", "chest supported row", "přítahy jednoruček s oporou hrudníku", "dumbbell incline row", "chest supported dumbbell row", "chest supported rows"], step: 2.5 },
  { name: "Leg Press", full: "Leg Press", cs: "Leg press", aliases: ["legpress", "leg press", "nohy na stroji", "nožní lis"], step: 5 },
  { name: "Lateral Raise", full: "Dumbbell Lateral Raise", cs: "Upažování", aliases: ["upažování", "upažování s jednoručkami", "upazky", "lateral raise", "lateral raises", "side lateral raise", "boky ramen", "upažování jednoruček", "dumbbell lateral raises"], step: 1 },
  { name: "Biceps Curl", full: "Dumbbell Biceps Curl", cs: "Bicepsové zdvihy", aliases: ["bicepsové zdvihy", "bicepsové zdvihy s jednoručkami", "biceps", "bicepsy", "zdvihy", "biceps curl", "bicep curl", "dumbbell curl", "bicák", "bicepsový zdvih", "bicepsové zdvihy jednoruček", "biceps curls", "bicep curls", "dumbbell bicep curl", "dumbbell curls", "dumbbell biceps curls", "curl s jednoručkami"], step: 1 },
  { name: "Triceps Pushdown", full: "Triceps Rope Pushdown", cs: "Triceps na laně", aliases: ["triceps na laně", "stlačování lana na triceps", "triceps", "lano", "stlacovani lana", "tricepsy", "rope pushdown", "triceps pushdown", "tricák", "triceps na kladce", "tricepsové stlačování kladky", "triceps rope pushdowns", "cable triceps pushdown", "rope triceps pushdown"], step: 2.5 },
  { name: "Cable Crunch", full: "Kneeling Cable Crunch", cs: "Zkracovačky na kladce", aliases: ["zkracovačky na kladce", "brucho", "bricho", "cable crunch", "zkracovačky s lanem", "břicho na kladce", "cable crunches", "rope crunch"], step: 2.5 },
  { name: "Lat Pulldown", full: "Lat Pulldown to Chest", cs: "Horní kladka", aliases: ["horní kladka", "stahování horní kladky k hrudníku", "kladka", "stahovani kladky", "stahovani horni kladky", "lat pulldown", "pulldown", "stahování horní kladky jako v B", "stahování horní kladky na prsa", "lat pull down", "lat pulldowns", "wide grip lat pulldown"], step: 2.5 },
  { name: "Incline Dumbbell Press", full: "Low-Incline Dumbbell Press", cs: "Šikmá lavice", aliases: ["šikmá lavice", "tlaky jednoruček na mírně šikmé lavici", "sikma", "sikmy tlak", "incline", "incline press", "incline dumbbell press", "tlaky jednoruček na šikmé lavici", "incline dumbbell bench press", "incline db press"], step: 2 },
  { name: "Romanian Deadlift", full: "Dumbbell Romanian Deadlift", cs: "Rumunský mrtvý tah", aliases: ["rumunský mrtvý tah", "rumunský mrtvý tah s jednoručkami", "rumunsky", "mrtvy tah", "rdl", "romanian deadlift", "dumbbell rdl", "rumunský tah", "rumunský tah s jednoručkami", "db rdl"], step: 2 },
  { name: "Shoulder Press", full: "Seated Machine Shoulder Press", cs: "Ramena na stroji", aliases: ["ramena na stroji", "tlaky na ramena vsedě na stroji", "ramena", "tlak na ramena", "tlaky na ramena", "shoulder press", "machine shoulder press", "tlaky na ramena na stroji", "tlak na ramena na stroji", "tlaky nad hlavu na stroji", "machine shoulder military press", "seated shoulder press", "shoulder press machine", "shoulder presses"], step: 2.5 },
  { name: "Reverse Pec Deck", full: "Reverse Pec Deck (rear delts)", cs: "Obrácený peck deck", aliases: ["obrácený peck deck", "obrácený peck deck na zadní ramena", "peck deck", "zadni ramena", "reverse fly", "reverse pec deck", "rear delt fly", "reverse peck deck", "obrácený pec deck", "reverse machine flyes", "rear delt machine"], step: 2.5 },
  { name: "Standing Calf Raise", full: "Standing Calf Raise", cs: "Výpony ve stoji", aliases: ["výpony ve stoji", "vypony", "lytka", "calf raise", "calf raises", "standing calf raises", "výpony na lýtka ve stoji"], step: 5 },
  { name: "Seated Leg Curl", full: "Seated Leg Curl", cs: "Zakopávání vsedě", aliases: ["zakopávání vsedě", "zakopavani", "leg curl", "zadni stehna", "seated leg curls", "zakopávání v sedě"], step: 2.5 },
  // Logged lifts, plan substitutions and other equipment variants.
  { name: "Skull Crusher", full: "Lying Barbell Triceps Extension", cs: "Francouzský tlak vleže", aliases: ["skull crushers","skullcrusher","skullcrushers","EZ bar skull crusher","lying triceps extension","lying triceps press","lying barbell triceps extensions"], step: 2.5, extra: true },
  { name: "EZ-Bar Curl", full: "EZ-Bar Biceps Curl", cs: "Bicepsový zdvih s EZ osou", aliases: ["biceps s ez osou","EZ curl","EZ bar curls","EZ bar bicep curl","EZ biceps curl"], step: 2.5, extra: true },
  { name: "Smith Machine Incline Bench Press", full: "Smith Machine Incline Bench Press", cs: "Šikmý bench na multipressu", aliases: ["smith incline bench press","incline smith press","incline smith machine bench press","incline smith bench press"], step: 2.5, extra: true },
  { name: "Incline Dumbbell Curl", full: "Incline Dumbbell Biceps Curl", cs: "Bicepsové zdvihy na šikmé lavici", aliases: ["incline dumbbell curls","incline curl","incline db curl","biceps v záklonu"], step: 1, extra: true },
  { name: "Reverse Hyperextension", full: "Reverse Hyperextension", cs: "Obrácená hyperextenze", aliases: ["reverse hyper","reverse hyperextensions","reverzní hyperextenze"], step: 2.5, extra: true },
  { name: "Incline Treadmill Walk", full: "Incline Treadmill Walking", cs: "Chůze do kopce na pásu", aliases: ["incline walk","treadmill incline walk","chůze do kopce"], step: 0, extra: true },
  { name: "Cable Lateral Raise", full: "Standing Low-Pulley Deltoid Raise", cs: "Upažování na kladce", aliases: ["one arm cable lateral raise","cable lateral raises","upažování s kladkou"], step: 1, extra: true },
  { name: "Pull-up", full: "Pull-up", cs: "Shyby", aliases: ["shyby", "shyb", "shyby (pull-up)", "pull up", "pullup", "pull ups", "pullups", "shyby nadhmatem", "shyb nadhmatem", "shyby na hrazdě"], step: 2.5, extra: true, body: true },
  { name: "Bench Press", full: "Barbell Bench Press", cs: "Bench press", aliases: ["bench", "bench press", "benchpress", "barbell bench press", "tlak na lavici"], step: 2.5, extra: true },
  { name: "GHD Sit-up", full: "GHD Sit-up", cs: "Sedy-lehy na GHD", aliases: ["břicho na GHD lavici", "břicho na GHD", "GHD", "GHD sit-up", "GHD situp", "GHD sit ups", "sedy-lehy na GHD", "ghd situps", "sedy lehy na ghd lavici", "sed leh na ghd", "sklapovačky na ghd", "glute ham developer sit up"], step: 2.5, extra: true, body: true },
  { name: "Lever Row", full: "Plate-Loaded Lever Row", cs: "Přítahy na pákovém stroji", aliases: ["přítahy na stroji", "veslování na stroji", "veslování na pákovém stroji", "přítahy vsedě na stroji", "lever rows", "leverage row", "leverage iso row", "seated lever row", "machine row", "seated machine row", "hammer strength row"], step: 2.5, extra: true },
  { name: "Dip", full: "Parallel Bar Dip", cs: "Kliky na bradlech", aliases: ["klik na bradlech", "dipy", "bradla", "dips", "parallel bar dips", "triceps dip", "triceps dips"], step: 2.5, extra: true, body: true },
  { name: "Cable Hammer Curl", full: "Cable Hammer Curl", cs: "Kladivové zdvihy na kladce", aliases: ["kladivový zdvih na kladce", "kladivové zdvihy na spodní kladce", "kladiva na kladce", "kladivové zdvihy s lanem", "kladiva s lanem", "biceps na laně", "cable hammer curls", "rope hammer curl", "rope hammer curls", "hammer curl na kladce", "hammer cable curl", "cable rope hammer curl", "cable hammer curls rope attachment"], step: 2.5, extra: true },
  { name: "Hanging Leg Raise", full: "Hanging Leg Raise", cs: "Zvedání nohou ve visu", aliases: ["přednožování ve visu", "zdvihy nohou ve visu", "zvedání nohou na hrazdě", "zvedání natažených nohou ve visu", "hanging leg raises", "hanging straight leg raise"], step: 2.5, extra: true, body: true },
  { name: "Dumbbell Bench Press", full: "Dumbbell Bench Press", cs: "Tlaky jednoruček na rovné lavici", aliases: ["tlaky s jednoručkami na rovné lavici", "flat dumbbell press", "db bench press", "dumbbell chest press"], step: 2, extra: true },
  { name: "Seated Cable Row", full: "Seated Cable Row", cs: "Veslování na spodní kladce", aliases: ["přítahy spodní kladky", "přítahy kladky vsedě", "seated cable rows", "cable row", "cable rows", "low cable row"], step: 2.5, extra: true },
  { name: "Hack Squat", full: "Hack Squat", cs: "Hacken dřep na stroji", aliases: ["hacken dřep", "hack dřep", "hack squat machine", "hack squats"], step: 5, extra: true },
  { name: "Machine Lateral Raise", full: "Machine Lateral Raise", cs: "Upažování na stroji", aliases: ["machine lateral raises", "lateral raise machine"], step: 2.5, extra: true },
  { name: "Cable Curl", full: "Cable Curl", cs: "Zdvihy na spodní kladce", aliases: ["bicepsové zdvihy na kladce", "biceps na kladce", "cable curls", "cable bicep curl", "cable biceps curl", "standing biceps cable curl"], step: 2.5, extra: true },
  { name: "Machine Dip", full: "Machine Dip", cs: "Tricepsový tlak na stroji", aliases: ["dipy na stroji", "dip machine", "seated dip", "machine dips"], step: 2.5, extra: true },
  { name: "Machine Crunch", full: "Machine Crunch", cs: "Zkracovačky na stroji", aliases: ["ab crunch machine", "machine crunches"], step: 2.5, extra: true },
  { name: "Assisted Pull-up", full: "Assisted Pull-up", cs: "Shyby s dopomocí stroje", aliases: ["shyby s dopomocí", "asistované shyby", "assisted pull ups", "machine assisted pull up"], step: 2.5, extra: true },
  { name: "Incline Chest Press", full: "Incline Chest Press", cs: "Šikmý tlak na stroji", aliases: ["šikmé tlaky na stroji", "machine incline press", "incline machine chest press", "incline machine press", "leverage incline chest press"], step: 2.5, extra: true },
  { name: "Back Extension", full: "Back Extension", cs: "Zvedání trupu na 45° lavici", aliases: ["zvedání trupu na 45° lavici pohybem v kyčlích", "hyperextenze", "hyperextensions", "45 degree back extension", "back extensions"], step: 2.5, extra: true, body: true },
  { name: "Neutral-Grip Dumbbell Press", full: "Neutral-Grip Dumbbell Press", cs: "Tlaky na ramena s neutrálním úchopem", aliases: ["jednoručky s dlaněmi proti sobě", "standing palms in dumbbell press", "neutral grip dumbbell shoulder press"], step: 2, extra: true },
  { name: "Chest-Supported Reverse Fly", full: "Chest-Supported Reverse Fly", cs: "Rozpažování s oporou hrudníku", aliases: ["dumbbell lying rear lateral raise", "incline reverse fly", "chest supported rear delt fly"], step: 1, extra: true },
  { name: "Leg Press Calf Raise", full: "Leg Press Calf Raise", cs: "Výpony na leg pressu", aliases: ["výpony na legpressu", "calf press on the leg press machine", "leg press calf raises", "calf press"], step: 2.5, extra: true },
  { name: "Lying Leg Curl", full: "Lying Leg Curl", cs: "Zakopávání vleže", aliases: ["zakopávání v leže", "lying leg curls", "prone leg curl"], step: 2.5, extra: true },
  { name: "Chin-up", full: "Chin-up", cs: "Shyby podhmatem", aliases: ["shyb podhmatem", "chinup", "chinups", "chin ups"], step: 2.5, extra: true, body: true },
  { name: "Hammer Curl", full: "Dumbbell Hammer Curl", cs: "Kladivové zdvihy", aliases: ["kladiva", "kladivové zdvihy s jednoručkami", "hammer curls", "dumbbell hammer curls"], step: 1, extra: true },
  { name: "Dumbbell Shoulder Press", full: "Dumbbell Shoulder Press", cs: "Tlaky na ramena s jednoručkami", aliases: ["tlaky jednoruček nad hlavu", "tlaky jednoruček na ramena", "seated dumbbell press", "db shoulder press"], step: 2, extra: true },
  { name: "Machine Biceps Curl", full: "Machine Biceps Curl", cs: "Bicepsové zdvihy na stroji", aliases: ["biceps na stroji", "machine bicep curl", "machine curl"], step: 2.5, extra: true },
  { name: "Barbell Curl", full: "Barbell Curl", cs: "Bicepsové zdvihy s osou", aliases: ["biceps s velkou činkou", "barbell biceps curl", "barbell curls"], step: 2.5, extra: true },
  { name: "Barbell Romanian Deadlift", full: "Barbell Romanian Deadlift", cs: "Rumunský mrtvý tah s osou", aliases: ["rumunský tah s osou", "barbell rdl"], step: 2.5, extra: true },
  { name: "Deadlift", full: "Deadlift", cs: "Klasický mrtvý tah", aliases: ["mrtvý tah s osou", "conventional deadlift", "barbell deadlift"], step: 2.5, extra: true },
  { name: "Decline Crunch", full: "Decline Crunch", cs: "Zkracovačky na šikmé lavici", aliases: ["decline crunches"], step: 2.5, extra: true, body: true },
  { name: "Seated Calf Raise", full: "Seated Calf Raise", cs: "Výpony vsedě", aliases: ["výpony v sedě", "seated calf raises"], step: 2.5, extra: true },
  { name: "One-Arm Dumbbell Row", full: "One-Arm Dumbbell Row", cs: "Přítahy jednoručky v předklonu", aliases: ["přítahy jednoručky", "one arm dumbbell rows", "single arm dumbbell row", "dumbbell row"], step: 2, extra: true },
  { name: "Incline Bench Press", full: "Incline Bench Press", cs: "Bench press na šikmé lavici", aliases: ["incline barbell press", "barbell incline bench press", "incline barbell bench press"], step: 2.5, extra: true },
  { name: "Hanging Knee Raise", full: "Hanging Knee Raise", cs: "Zvedání kolen ve visu", aliases: ["přitahování kolen ve visu", "hanging knee raises"], step: 2.5, extra: true, body: true },
  // Dumbbells and bodyweight at home.
  { name: "Barbell Squat", full: "Barbell Back Squat", cs: "Dřep s osou", aliases: ["dřep", "dřepy", "squat", "back squat", "squats", "dřepy s osou"], step: 2.5, extra: true },
  { name: "Hip Thrust", full: "Barbell Hip Thrust", cs: "Hip thrust s osou", aliases: ["hip thrusts", "barbell hip thrusts"], step: 2.5, extra: true },
  { name: "Goblet Squat", full: "Dumbbell Goblet Squat", cs: "Dřep s jednoručkou u hrudi", aliases: ["goblet dřep", "dřep s jednoručkou", "goblet squats"], step: 2, extra: true },
  { name: "Dumbbell Lunge", full: "Dumbbell Lunge", cs: "Výpady s jednoručkami", aliases: ["výpady", "výpad", "lunges", "dumbbell lunges"], step: 2, extra: true },
  { name: "Dumbbell Floor Press", full: "Dumbbell Floor Press", cs: "Tlaky jednoruček na zemi", aliases: ["floor press", "tlaky na zemi"], step: 2, extra: true },
  { name: "Bent-Over Dumbbell Row", full: "Bent-Over Two-Dumbbell Row", cs: "Přítahy jednoruček v předklonu", aliases: ["přítahy v předklonu s jednoručkami", "bent over dumbbell rows"], step: 2, extra: true },
  { name: "Dumbbell Triceps Extension", full: "Overhead Dumbbell Triceps Extension", cs: "Triceps s jednoručkou nad hlavou", aliases: ["triceps nad hlavou", "overhead triceps extension"], step: 1, extra: true },
  { name: "Dumbbell Calf Raise", full: "Standing Dumbbell Calf Raise", cs: "Výpony s jednoručkami", aliases: ["dumbbell calf raises"], step: 2, extra: true },
  { name: "Push-up", full: "Push-up", cs: "Kliky", aliases: ["klik", "push ups", "pushup", "pushups"], step: 2.5, extra: true, body: true },
  { name: "Incline Push-up", full: "Incline Push-up", cs: "Kliky s rukama na lavici", aliases: ["kliky na lavici", "šikmé kliky", "incline push ups"], step: 2.5, extra: true, body: true },
  { name: "Close-Grip Push-up", full: "Close-Grip Push-up", cs: "Úzké kliky", aliases: ["diamantové kliky", "close grip push ups", "triceps push up"], step: 2.5, extra: true, body: true },
  { name: "Bodyweight Squat", full: "Bodyweight Squat", cs: "Dřep s vlastní vahou", aliases: ["dřepy s vlastní vahou", "air squat", "bodyweight squats"], step: 2.5, extra: true, body: true },
  { name: "Split Squat", full: "Split Squat", cs: "Dřep v rozkročení", aliases: ["split squats", "výpad na místě"], step: 2.5, extra: true, body: true },
  { name: "Glute Bridge", full: "Glute Bridge", cs: "Most", aliases: ["zvedání pánve", "glute bridges", "butt lift"], step: 2.5, extra: true, body: true },
  { name: "Single-Leg Glute Bridge", full: "Single-Leg Glute Bridge", cs: "Most na jedné noze", aliases: ["single leg glute bridges", "most po jedné noze"], step: 2.5, extra: true, body: true },
  { name: "Inverted Row", full: "Inverted Row", cs: "Přítahy pod hrazdou", aliases: ["australské shyby", "inverted rows", "bodyweight row"], step: 2.5, extra: true, body: true },
  { name: "Superman", full: "Superman", cs: "Superman", aliases: ["supermany", "supermans"], step: 2.5, extra: true, body: true },
  { name: "Bench Dip", full: "Bench Dip", cs: "Tricepsové kliky o lavici", aliases: ["kliky o lavici", "bench dips", "dipy o židli"], step: 2.5, extra: true, body: true },
  { name: "Crunch", full: "Crunch", cs: "Zkracovačky", aliases: ["zkracovačky na zemi", "crunches"], step: 2.5, extra: true, body: true },
  { name: "Reverse Crunch", full: "Reverse Crunch", cs: "Obrácené zkracovačky", aliases: ["reverse crunches"], step: 2.5, extra: true, body: true },
  { name: "Dead Bug", full: "Dead Bug", cs: "Dead bug", aliases: ["dead bugs", "mrtvý brouk"], step: 2.5, extra: true, body: true },
];

export function exerciseKey(name: string): string {
  return name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

const byName = new Map<string, ExerciseDef>();
for (const exercise of EXERCISES) {
  for (const name of [exercise.name, exercise.full, exercise.cs, ...exercise.aliases]) {
    byName.set(exerciseKey(name), exercise);
  }
}

// The library is read on the first name the 75 do not know. Names go before Czech names and those before aliases, and
// nothing takes a name that is already used.
let library: Map<string, LibraryExercise> | null = null;
function libraryNames(): Map<string, LibraryExercise> {
  if (library) return library;
  library = new Map();
  for (const names of [(e: LibraryExercise) => [e.name], (e: LibraryExercise) => [e.cs], (e: LibraryExercise) => e.aliases]) {
    for (const exercise of LIBRARY) {
      for (const name of names(exercise)) {
        const key = exerciseKey(name);
        if (!byName.has(key) && !library.has(key)) library.set(key, exercise);
      }
    }
  }
  return library;
}

// Match whole names. Equipment and grip variants can have different loads and illustrations.
export function findExercise(name: string): ExerciseDef | undefined {
  const key = exerciseKey(name);
  return byName.get(key) ?? libraryNames().get(key);
}

/** The library's own record, or nothing for one of the 75 and for unknown names. */
export function inLibrary(name: string): LibraryExercise | undefined {
  const key = exerciseKey(name);
  return byName.has(key) ? undefined : libraryNames().get(key);
}
