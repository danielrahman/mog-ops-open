# MOG OPS API v1

Types: `api.ts`. Game rules (ranks, XP, missions, streak, mascot): `game.ts`. Example responses for mocks and tests: `fixtures/`. The fixtures are test data only. Never load them into real data. Where the server had a choice, `server/CONTRACT-NOTES.md` says what it does.

## Basics

- One user. Every route except `GET /v1/health` needs `Authorization: Bearer <token>`. The token is a server secret (`MOG_TOKEN`) and lives in the app's secure storage. A wrong token gets 401.
- Base URL: local `http://127.0.0.1:8787`, production the Worker URL after deploy.
- JSON in and out, UTF-8. Errors are `ApiError` with a Czech message that is safe to show: 400 `bad_request`, 401 `unauthorized`, 404 `not_found`, 409 `conflict`, 413 `too_large`, 429 `rate_limited`, 502 `model_error`, 500 `internal`.
- Time: every timestamp has an offset. The logical day (`DayKey`) starts at midnight, Europe/Prague (`DAY_START_HOUR` in game.ts). The person can choose another hour through the coach; it applies from the next day, older days keep theirs, and `Training.dayStarts` lists the changes for the app. With 9:00, a dinner at 21:00 and a snack at 1:00 belong to the same day. A diary in use before 30. 12. 2026 keeps its 9:00.
- The app's data module has no clock. Anything time-based comes from the server (`Today.now`), and `InputRequest.createdAt` comes from the view.

## Setup, API keys and the mog icon

Types: `setup.ts` and `profile.ts`. Every route here answers with the whole `Setup`.

- `GET /v1/setup`: `done` is false until the first `PUT`, and the app then opens the setup instead of its tabs. Keys come only as `source` and `last4`.
- `PUT /v1/setup` with a complete `Profile`: name, goal, note for the coach, targets, equipment, the training plan and optionally `body` (weight, height, birth year, sex, everyday movement), which sharpens the first estimate and sets the lowest target. The coach, missions, meal plan and Fitko read it from there.
- `PUT /v1/keys/:provider` with `{ key }`, provider `openai` or `anthropic`. The server lists the provider's models with the key, which is free, and stores it encrypted with a key derived from `MOG_TOKEN`. A key the provider refuses gets 400 with a Czech reason. `DELETE` removes it. A stored key wins over the Worker's secret.
- `POST /v1/icon` with `IconRequest`: the portrait is uploaded first as media (JPEG or PNG) and needs an OpenAI key. Every icon has the same black-and-white look. The server keeps a color original for the exercise pictures, which no route serves. The icon is drawn in the background and announced by `changed: ['settings']`. The portrait is deleted when the job ends. 409 while another icon is being made.
- `PATCH /v1/icon` with `{ photos }` turns exercise pictures with the person's likeness on or off. Each picture is a paid request.
- `DELETE /v1/icon` removes the icon, a waiting portrait and all exercise pictures with the likeness.

## Private groceries

All routes below require the existing MOG bearer token. The web browser only visits the official Rohlík login and a temporary loopback listener on the Mac.

- `GET /v1/pantry?query=skyr&offset=0` reads a page with up to 25 lots, aggregate counts and connection status. Dates follow Prague calendar days. Quantities are estimates. Status values are `possible`, `check`, `avoid` and `gone`. A package count and total weight describe the same delivery. Add `history=1` for purchase frequency and last delivery per SKU.
- `GET /v1/pantry?from=2026-12-01&to=2026-12-03` lists actual delivered quantities in the given inclusive range. Either date is optional. This view takes priority over history and returns no remaining quantities.
- `POST /v1/pantry/import` accepts a validated batch of complete projected deliveries. See `server/src/rohlik-data.ts`. Re-importing the same delivery preserves user corrections. Only changed lots trigger a Today refresh. It never writes meals.
- `POST /v1/rohlik/connect` starts a single-use PKCE flow for a local listener port. `POST /v1/rohlik/callback` accepts the returned state and code from the authenticated Mac helper. Neither endpoint returns account credentials.
- `GET /v1/rohlik` reports link and refresh state. `POST /v1/rohlik/sync` requests an immediate read. `DELETE /v1/rohlik` removes local authorization and attempts revocation, keeping imported groceries. Status issues distinguish missing labels, an unavailable provider and a required login.

## Input: voice, photo, text

1. Media first: `PUT /v1/media/:id` with the raw bytes and the real `Content-Type`: `image/jpeg`, `image/png`, `audio/mp4`, `audio/m4a`, `audio/wav`, `audio/webm` or `audio/ogg` (Chrome and Firefox record voice as webm and ogg). `image/heic` is stored, but a photo turn cannot read it, so the app sends JPEG. The client picks the id (`m_` + UUID). Repeating the same PUT is harmless. Limit 15 MB. Media is private in R2 and only readable through `GET /v1/media/:id` with the token. No public URLs, ever.
2. Then `POST /v1/inputs` with `InputRequest`. The answer is 202 `InputAccepted`. The same `requestId` sent again returns the same ids with the current status and starts nothing new. That makes the offline queue safe to retry. The same `requestId` with a different body gets 409. A failing model or transcription still answers 202; the error comes as `turn` with `status: error` and a Czech `error`.
3. The server works through the turn and reports everything on the event stream:
   - `entry` with the user entry (`status: queued`), later replaced by the same id with `transcript` filled in,
   - `turn` with `transcribing`, `thinking`, `done` or `error`,
   - `entry` with a `coach` entry (`streaming: true`), then `delta` events appending text, then the final `entry` with `streaming: false`,
   - `entry` with a `report` entry when the agent logged a meal, workout or weight,
   - `changed` naming what the app should refetch (`today`, `training`, `progress`...).
4. `createdAt` decides the day and the default meal time. The agent may set an earlier time when the transcript says so ("včera v devět večer..."). Late inputs from the offline queue land on the right day.
5. A voice turn transcribes first (speech-to-text on the server, Czech), then runs the agent with the transcript. A photo turn accepts 1–4 unique images plus one optional voice note. The server orders images first and identifies the last audio attachment by voiceMediaId. The client sends them in one request with an optional caption. Text goes straight to the agent.
6. Turns of one user run one at a time, in `createdAt` order.

## Dictation

`POST /v1/transcribe?durationMs=<ms>` with a recording as the raw body and its real `Content-Type` (`audio/mp4`, `audio/m4a`, `audio/wav`, `audio/webm` or `audio/ogg`, at most 15 MB) answers 200 `Transcript` with the text. It uses the same speech-to-text model and vocabulary as a voice turn, stores nothing and starts no turn: the app puts the text into the composer, where it can be edited before it goes out as a text input. `durationMs` is optional and only prices the transcription. A failed transcription answers 502 `model_error` with a Czech message; the app then offers to try again or to send the recording as a voice input.

## Event stream

- `GET /v1/events?after=<seq>`: `text/event-stream`. Each event is `id: <seq>` and `data: <StreamEvent JSON>`. `Last-Event-ID` works like `after`. A `ping` comes every 15 s. Events are kept for at least 7 days, so a client that was offline catches up from its last seq.
- `GET /v1/events/poll?after=<seq>&wait=<s>`: the same events as `EventsPage`, long poll up to 25 s, for clients that cannot hold a stream.
- The stream opens with the comment `: ok` and `retry: 3000` right away. Apple's URLSession hands over the response head only with the first body bytes.
- An entry's `seq` is the seq of the event that created it. A replacement (same id, a new `entry` event) keeps the entry's `seq`, so the thread keeps its order.
- `delta` events are not replayed from storage after the turn ends, and the last part of a reply may come only in the final `entry`. Always replace the streamed text with the final entry's text.

## Thread

`GET /v1/thread?before=<seq>&limit=<n>` returns entries oldest first, `limit` default 50, max 200. Without `before` it returns the newest page. `last` is the stream position when the page was read: open `GET /v1/events?after=<last>` and no event is missed, replacements of entries already on the page included.

Chips with `open` name app routes: `/jidlo/<mealId>` opens the meal detail, `/kouc?opravit=<mealId>` opens Kouč so that the next message corrects that meal (the input carries `context.mealId`).

## Meals

- `GET /v1/meals/:id`: the meal with items, ranges and drivers (what changes the estimate most, with one-tap options).
- `PATCH /v1/meals/:id` with `MealPatch`: eaten fraction (the ½ in the detail), driver choices, leftover offer, or `deleted: true`. Returns the recalculated meal and sends `changed: ['today']`.
- Meal cards are rebuilt from the stored meal on read. A correction updates the original cards by ID and seq. Use the latest chip action for the reverse operation. Old options without nutrient deltas only adjust the values they specify.
- Meals are saved immediately with ranges. A one-tap correction follows in the report's chips. The agent asks a question only when confidence is `low` and the answer changes the total by more than ~150 kcal.

- Optional `sugars` and `freeSugars` are grams within carbs. Item values are for the listed portion. Meal and daily totals reflect the eaten fraction and selected options. Unknown values are omitted. Mixed coverage sets `sugarsPartial` or `freeSugarsPartial`. `Today.freeSugarLimits` gives the rounded 5% and 10% energy references for free sugars only.
- An item's optional `nutrients` includes a source and only available values, with units in the keys (`G` or `Mg`). Totals list keys with incomplete coverage in `nutrientsPartial`. A changed recipe without matching nutrient data drops this breakdown from totals until corrected. Salt and sodium are separate measures.

## Training

- `GET /v1/workouts/:id` returns the selected workout with its current sets, effort and comparisons against earlier sessions. The coach link `/fitko/:id` stays valid after a newer workout is logged. An unknown ID returns 404.
- Authenticated `GET /v1/exercise-photos` returns `{photos:[{name,id}], library:[name]}`: completed pairs, newest requests first, and the big library's lifts in the plan or the last 30 workouts, whose drawings the app then downloads. Download the JPEG via authenticated `GET /v1/media/:id`. A training change event refreshes the index. The app keeps the built-in guide while waiting.
- Authenticated `GET /v1/exercise-art/:id/:pose` returns the PNG drawing of an exercise from `library.ts`, pose 0 or 1. The server fetches it once from the pinned Fud AI release, checks its SHA-256 and keeps it in R2. An exercise without a drawing gets 404.
- Authenticated `POST /v1/exercise-photos` with `{name}` requests a catalogue or previously logged exercise and returns `{status}` (bundled, queued, pending or ready). The coach's `request_exercise_photo` also accepts new exercise names before the first set. Logging and renaming queue missing illustrations automatically. No workout is created by a photo request.

- `GET /v1/training`: next planned workout, the latest logged one with previous values and badges, short history, the coach's note for next time.
- `PATCH /v1/workouts/:id` with `{ effort: 1-5 }`.
- The same PATCH accepts `{edit: {action, position, name, sets, newName?, setNumber?}}`. Actions are `rename`, `remove`, and `remove_set`. Position and set number are 1-based. Name and current set count must match or the server returns 409. Removing the last exercise removes the session. The coach obtains these fields through `get_training` (8 sessions per page, optional exercise/dayKey/workoutId and offset).
- Workouts are logged by text or voice, after the fact or while training ("Kladka 47 a půl, jedenáct, deset, devět, poslední na doraz"). Reps in reserve only when said ("zbyly dvě"). One effort number 1-5 per workout.

## Food plan and progress

Open days may include `today.foodPlan`. Recommendations are computed at read time from the previous 14 days and current nutrient totals. A plan never logs a meal. Weekly `checkin.detail` separates missing and open days from closed days with food. Missing data is not zero intake.

## Today, brief, day close

- `GET /v1/today`: everything the Dnes screen shows, including `now`, missions, streak, rank and the mascot line. The line's `text` is empty when it would only confirm a log or repeat the numbers (`DNES_QUIET` in `server/src/gamelogic.ts`); news and advice (late night, a record, a promotion, 7 days in a row, a used freeze) keep it. The streak week is the calendar week, Monday to Sunday (`future` for days to come). `remaining` goes negative above the target.
- `POST /v1/brief/:id/accept` puts the suggestion on the timeline as `planned`. `POST /v1/brief/:id/another` asks the agent for a different suggestion. Both return `Today`.
- `POST /v1/day/close` with `{ requestId }` closes the current logical day early, adds the day's XP and returns `DayClose`. Closing twice returns the same result. The app has no button for it since 23. 12. 2026; days close by themselves when the next one starts, not before 4:00.
- Ask the coach to reopen a day via `POST /v1/inputs`. Its `reopen_day` tool opens today or any of the last 60 days; an older day closes again by itself the next morning. It preserves the diary, removes only close-time XP and refreshes Today and Progress. Repeating the request on an open day has no effect. Retrying the cancelled close ID returns 409. A new close with a fresh ID recalculates rewards and Sunday's weekly review.

## Progress, settings, reminders, export

- `POST /v1/sets` logs one set without the coach: `{ requestId, at, exercise, kg, reps, title? }`, or takes one back: `{ requestId, at, undo }` with the set's id. Idempotent by `requestId`, which becomes the set's `id`. Sets of one logical day join one workout. Returns `{ ok, workoutId }`. `GET /v1/training` carries `log` with today's sets and the last earlier session of each lift.
- `GET /v1/progress`: weekly check-in, weight points and trend, strength of the four lifts trained most (`unit` kg: estimated 1RM by Epley, `unit` reps: best single set of a bodyweight lift). `looks` is always empty since 23. 12. 2026.
- `Progress.targets` holds the daily target and what the diary says about it (`spec/targets.ts`). `advice.state` is `waiting` with too little data, `hold` when the target fits, or `change` with a proposed `advice.kcal`. It needs at least 6 weigh-ins over 14 days, the last one at most 4 days old, and food on 70 % of the days. The energy used is the food eaten minus 7700 kcal per kg of the weight's slope, so steps and workouts are already in it.
- `Progress.waist` holds the waist by days in centimetres. It is logged through the coach.
- `PATCH /v1/targets` with any of `{ kcal, p, c, f, fiber, goal }` changes the target from today and answers with `Progress`. Sending the current `kcal` confirms it. Either way no new proposal comes for 7 days, and one proposal moves the target by at most 200 kcal. Carbs, fat and fiber are computed by the server unless the request names them. The coach does the same through `set_targets`, only when the person asks or agrees.
- `GET /v1/settings`, `PATCH /v1/settings`: model per role (chat, photo, weekly), switchable between Anthropic and OpenAI at any time. The next turn uses the new model; history stays. A PATCH is merged into the current settings: one role, one reminder field or the speech-to-text model (`stt`) can change alone.
- The read-only `coachTools` list in settings shows the registered tool names without starting a conversation or changing the diary.
- What the coach changes on request, besides the diary: the training plan, the note about the person, food tastes and own dishes, reminders, the daily target, missions, XP, the day's start hour, reminders on or off and its own models (`server/src/controls.ts`). `get_settings` tells the current values. It never goes under the lowest daily energy.
- `DELETE /v1/memory/:id`: forget one remembered fact.
- `GET /v1/reminders`: reminders for the next 7 days, the days of repeating ones included, at most `reminders.maxPerDay` a day (10 by default). The app schedules them as local notifications and refetches after `changed: ['reminders']`.
- `GET /v1/export/:dayKey`: the day as Markdown, for reading elsewhere or in any AI (`docs/data.md`). A local script saves it to `denik/`.

## Privacy

Photos, audio and health data never leave the user's storage except to the chosen model provider for the turn that needs them. Nothing is public.
