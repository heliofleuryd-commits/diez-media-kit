---
name: gta6-longform-script
description: Turn one of Helio's GTA 6 topics into a long-form YouTube video package - study the long videos winning on that topic right now, write the voice script in Helio's style, map every line to footage we already have, and list the scenes Helio still has to record. Use when Helio asks for a long-form or YouTube video script, the weekly long video, "what should I record for the long video", or wants a Short or a group of Shorts turned into a long video. The edit itself comes afterwards with gta6-edit.
---
# GTA 6 long-form script

One long video a week, built from topics that already won as Shorts. This skill produces the package Helio records from:

1. the title and thumbnail words,
2. the voice script, ready to read,
3. the shot list: which footage goes under each line and whether we have it,
4. the recording list: scenes the winning videos show that we don't have yet.

Helio records the voice and the missing scenes, then the edit is done with `gta6-edit` (see "After the recording").

Use the most capable model for steps 3 to 6. The value is in the breakdown and the writing, not in the transcripts.

## Rules that always apply

- **Structure and ideas from other creators, never their words.** Transcripts are study material. No sentence, joke or catchphrase of theirs goes in the script, and transcripts are not saved in the project or sent to Helio unless Helio asks.
- **Facts come from Helio's own Shorts and Helio's own gameplay.** Codes, prices, locations and steps taken from someone else's video are marked `[CHECK IN GAME]` in the script until Helio confirms them. Never invent a number.
- **Never fill a footage gap silently.** If a line has no clip, it goes on the recording list.
- This project only writes and edits. It never posts or schedules.
- Mute every video opened in Helio's browser, and pause it.

## Step 1. Pick the topic

Take the topic Helio names. If Helio names none, read the project memory note `youtube-long-form-ideas.md` and the research doc it links, and propose the highest-ranked idea not made yet. Say which one in one line and carry on.

## Step 2. Find 3 to 5 reference videos

Search YouTube for the topic (uploads from the last month, sorted by view count). The cloud machine cannot open youtube.com: use Claude in Chrome on Helio's PC, and fetch slowly, about one page a second.

Keep a video when it is long-form (over 5 minutes), about the same thing we can show, and a clear winner: views far above the channel's subscriber count, or above 500K. Small channels count most, because they prove the topic carries the video and not the channel. Add one video that flopped on the same topic when there is one, to see what it did differently.

Write down for each: title, channel and subscribers, views, length, age, link.

## Step 3. Get the transcripts

1. **TokScript** `get_youtube_transcript`, one video per call. The free plan gives 5 a day and the bulk tools need a paid plan, so spend the 5 on the best references.
2. **Chrome on Helio's PC** for the rest. Open the watch page, then run this in the tab (in two calls if the first times out: everything up to the click, then the rest):

```js
const sleep = ms => new Promise(r => setTimeout(r, ms));
const quiet = () => { document.querySelectorAll('video').forEach(v => { v.muted = true; v.pause(); });
  try { document.getElementById('movie_player')?.mute?.(); } catch (e) {} };
quiet(); window.scrollTo(0, 600); await sleep(1500); quiet();
document.querySelector('ytd-text-inline-expander tp-yt-paper-button#expand')?.click(); await sleep(1500);
[...document.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === 'Show transcript')?.click();
let segs = []; for (let i = 0; i < 30; i++) { await sleep(500); quiet();
  segs = document.querySelectorAll('ytd-transcript-segment-renderer, transcript-segment-view-model'); if (segs.length > 5) break; }
const pr = document.querySelector('ytd-watch-flexy')?.playerResponse || window.ytInitialPlayerResponse;
const full = [...segs].map(s => s.innerText.replace(/\s*\n\s*/g, ' ').trim()
  .replace(/^(\d+:\d+(?::\d+)?) .*? seconds? /, '[$1] ')).join(' ');
const d = pr?.videoDetails;
[`${d?.title} | ${d?.author} | ${d?.lengthSeconds}s | ${d?.viewCount} views`].concat(full.match(/[\s\S]{1,980}/g) || [])
```

   The tool cuts any string at 1,000 characters, which is why the text comes back in pieces. YouTube's caption address and its transcript API both return nothing from a script, so the panel is the way in.
3. A video with gameplay sound only has no script to study (the 1.7M "6 SOLO Bank Heists" is one). Study its title, length and chapter order instead.

## Step 4. Break each reference down

For each video write a beat map, not a summary: time, what the beat does, what is on screen. What is on screen can be read from the words ("this location on the map" is a map shot, "sell value 33,000" is the scan screen).

Mark in every reference:
- **The first 30 seconds:** what is promised, what is shown, what is held back for later.
- **Open loops:** lines that promise something later, and where they pay off.
- **Section pattern:** what every section contains, in order, and how long it runs.
- **Bridges** between sections, and where the like or subscribe ask sits.
- **Proof moments:** the shot that proves it worked.
- **Things that went wrong** and were kept in.
- **The ending.**

Then list every kind of scene the references show. This list feeds step 7.

## Step 5. Choose the format

Read `references/winning-formats.md` for the four formats seen so far, with their beat maps and numbers, and add to that file when a new reference teaches something new. It sits beside this file in the `diez-media-kit` repository under `skills/gta6-longform-script/`, with a copy in the GTA Editor project files at `/mnt/project-files/skills/gta6-longform-script/`. In short:

| Format | Use it for | Length |
|---|---|---|
| Challenge run: "I Robbed X Undetected" | several robberies or stunts in one run | 15 to 40 min |
| Complete guide: "You're Doing X WRONG" | one method explained end to end | 12 to 23 min |
| Numbered list: "10 Things / Top 10" | many separate spots, cars or tips | 9 to 25 min |
| Single build or secret | one car build, one easter egg | 6 to 8 min |

For the first videos aim for the short end. A 10 minute video that people finish beats a 25 minute one they leave.

## Step 6. Write the script

**Budget.** The scripted references run at about 200 words a minute, the same pace as Helio's Shorts. 10 minutes is about 2,000 words. Give every section a word count before writing.

**Source material.** Helio's finished Short scripts are in the project file `VIRAL REMAKES voice texts.txt` (the "Full voice" blocks, 27 videos) and in the build reports on the PC. Start every section from Helio's own script for that topic: the steps and numbers there are already checked. A Short is 60 to 140 seconds because everything was cut to the bone, so the long version adds back what the Short had no room for: why it works, what goes wrong, the choice between two ways, the proof at the end.

**The opening, first 30 seconds:**
- First sentence: the result or the stake, with a number. Helio's proven shapes are in the memory note `best-intro-styles.md` ("Did you know", "How does nobody know", "Here's how to", "Don't move on from chapter 3", a superlative, a concrete number, "undetected every single time", "not only X but also Y").
- Second beat: what the viewer gets, as a short range from smallest to biggest.
- Third beat: one thing held back for the end ("and at the end I'll show you...").
- No greeting, no "welcome back", no channel intro. The best moments of the video play under these lines.

**Every section:**
1. Name the place or item and its number in the run.
2. Say what makes this one different or hard.
3. The steps, in Helio's instruction voice ("go to this location on the map", "snap gun in", "this is the most important part").
4. One thing that went wrong or nearly did. Keep real mistakes in: both robbery winners are built on them.
5. The payoff with the exact number, and the running total when it is a run.
6. A bridge that opens the next section ("but that was the easy one").

**Keeping people watching:**
- A new open loop about every 60 to 90 seconds, paid off within 2 or 3 minutes.
- Order: a strong one first, the strongest last, the weakest in the middle and shortest. When several sections are alike, play them as a fast montage with one line each, as the 13 banks video does.
- One like and subscribe ask, after the first real payoff (about a quarter in), tied to the value just given. Not at the start.
- Things to screenshot: a map with the route, a list of codes, a checklist at the end.
- A rule the viewer can argue about ("does it count as undetected if...") brings comments.

**Helio's voice.** First person, talking to "you", short spoken sentences, confident. Phrases Helio really uses: "you could leave now, but you already know we like to do this in style", "this is the most important part", "trust me it is worth it", "to prove this works", "which is absolutely crazy". Take out the Shorts lines that don't fit long-form: "save this video because I know you're gonna forget" becomes a screenshot moment, and the "76% not following" outros go.

**The ending.** Recap the total in one line, name the next video, stop. No long goodbye.

**Titles and thumbnail.** Give 5 titles in the shapes that won ("I Robbed the BIGGEST ... Undetected", "You're ... WRONG in GTA 6 (Do This Instead)", "DON'T ... Until You Do THIS", "These ... Make You RICH", "I Turned ... Into ..."), each under 60 characters where possible, with one word in capitals. Give 2 or 3 thumbnail ideas of at most 4 words each.

**Format of the script.** Plain text to read straight through, with a heading per part and nothing else in the way. Mark unconfirmed facts `[CHECK]` in bold and put places for a live reaction in italics. The footage goes in a separate shot list (step 7), one row per shot: part, the first words of the line it sits under, what to show, where the footage is.

## Step 7. Footage map and recording list

For every row of the shot list give one status:
- **HAVE:** the clip exists. Name the Short it came from and the replay file when known (the `.prproj` clip lists and build reports name them).
- **LONGER TAKE:** we have it, but only as the 2 to 5 second cuts a Short uses. Check the raw replay for the unbroken stretch.
- **RECORD:** we don't have it.

Look first in the old edit folder of each Short, `D:\OBS NEW\_claude\projects\<video>\`: `raw_lines.txt` and `log.txt` hold the words of the Short, and `sheets\` holds a contact sheet of every replay with one frame every 4 seconds. Reading those costs the PC nothing and shows which scenes exist. For exact numbers (stats panels, prices), copy the one replay that holds them to the cloud machine and pull single frames with ffmpeg; replays up to about 400 MB can be copied.

Raw replays are on Helio's PC. They were recorded wide (the edit notes treat them as 2560 wide), so they fill a 16:9 frame, but the finished Shorts are vertical crops and cannot be reused as they are. Opening the replays means contact sheets with the `gta6-edit` tools on the PC: do it when the PC is free, and until then mark the status as "not checked" and not as HAVE.

Scenes the winning videos keep showing that Shorts footage usually lacks. Check each one for every video:
- the map with the location, held long enough to screenshot;
- the price, stat or scan screen for every claim (sell value, cost to register, tracker or no tracker, stats after each upgrade);
- the whole action in one unbroken take, walking in to driving away;
- the proof shot (walking past the police, the bank balance going up, the car in mud);
- the money being sold or banked, and a running total;
- what went wrong, and the second attempt;
- the scouting or preparation before the action (buying the gear, parking the stash car);
- before and after of a build, and a real test of it;
- driving shots between places, for the bridges;
- 15 to 20 seconds of the best moments for the opening.

Write the recording list as a to-do for one session: grouped by place in the game so Helio does not drive back and forth, each line with what to do, how long to hold it, and what must be visible (minimap, money counter, the scan screen). Say which of the reference videos shows that scene, so Helio can look at how it was done.

## Step 8. Deliver

One Claude Doc per video, titled with the working title:
1. Titles and thumbnail words.
2. What it is based on: the references with views, channel size and length, and the three or four things taken from them.
3. The shot list.
4. The recording list, as tick boxes.
5. The script to read.

Models for layout: "Long video 1: I Built the BATMOBILE in GTA 6" (https://claude.ai/artifact/VakgNSUdn4gaKNJyj4YXqt), which has the footage checked against the replays, and the robbery run (https://claude.ai/artifact/9ZCyXKk54xbYoNH7pYwZ61).

Then add one line for the video to the Notion database **GTA LONG FORM** (https://app.notion.com/p/441db1c7c85a816a986aebafabdd9913, data source `collection://441db1c7-c85a-81ee-99df-000b723311a7`), which is where Helio reviews long-form scripts. It has the same fields as the "GTA 6" database for Shorts: `Content name`, `Status`, `Publish date`. Name it like the Short plus "(long form)", set Status to "Scripting", and put in the page: a link to the Claude Doc, the titles, the full script to read, and the recording list as tick boxes. Never write long-form scripts into the "GTA 6" database, and never change its lines.

Tell Helio in a few lines: the format chosen and why, how long the video will run, how much of the footage exists, and how many scenes are left to record. Save the idea's status in the memory note `youtube-long-form-ideas.md`.

## After the recording

Helio sends the voice recording and the new clips. The edit follows `gta6-edit` with these differences: a 16:9 sequence, shots that run 4 to 10 seconds and not 2, long takes left whole where the action carries itself, map and price screens held still, a running total on screen for runs, chapters in the description. Deliver one version, as always, and report gaps.

Each section of the finished long video is also a ready-made Short, and the 16:9 master is what goes to YouTube. On Instagram a Reel can be up to 20 minutes, but Instagram says Reels over 3 minutes are not recommended to new audiences (read December 2026), so there the long video works for followers only: cut it into parts of under 3 minutes for reach.

## Each week

After a long video has been up for a week, ask Helio for its views, average view duration and the retention graph. Write what the graph shows (where people left, which section held) into `references/winning-formats.md`, so the next script learns from our own videos and not only from other channels.
