#!/bin/bash
# The app decodes the server's sky and reads every date on it like the desktop.
set -euo pipefail
cd "$(dirname "$0")/../.."
export TZ=Europe/Helsinki
SKY=$(mktemp)
export SKY
trap 'rm -f "$SKY"' EXIT
npx tsx --eval '
import { buildSky } from "./src/core/sky.ts";
import { daysUntil, dialAngle, dialPosition, lessonAt, levelAt, replayAt, skyCounts, slotDate } from "./src/core/sky-view.ts";
import { studyDate } from "./src/core/session-target.ts";
const now = new Date(2026, 3, 11, 18).getTime(), day = 86_400_000, ago = (days: number) => now - days * day;
const topic = (id: string, levels: string[]) => ({ id, title: id, mock: id === "mock", level: levels.at(-1) ?? "unscored", practice: 0, struggling: false, attempts: [], next: "Starting point",
	started: levels.length ? ago(38) : undefined, history: levels.map((level, i) => ({ at: ago(36 - i * 9), level })) });
const node = (i: number, chatId: string) => ({ id: "n" + i, name: "", statement: "", aliases: [], createdAt: new Date(ago(38 - i)).toISOString(), provenance: [{ chatId, messageId: "" }] });
const readings = [0, 700].map(older => {
	const nodes = Array.from({ length: 30 }, (_, i) => node(i, ["one", "src_1", "gone"][i % 3]!)), topics = [topic("a", ["weak", "recheck", "confirmed", "weak"]), topic("b", []), topic("mock", ["unscored"])];
	const subject = { id: "physics", name: "Physics" };
	const sky = buildSky({ nodes, chains: [{ id: "x", premises: ["n0"], conclusion: "n1", createdAt: "", provenance: [] }] } as never,
		[{ id: "one", kind: "lesson", title: "One", created: ago(40 + older), topics, edges: [{ from: "a", to: "b" }], about: new Map([["n0", "a"]]), target: "2026-04-20", subject },
			{ id: "two", kind: "lesson", title: "Two", created: ago(10), topics: [topic("c", ["weak"])], edges: [], about: new Map(), subject },
			{ id: "src_1", kind: "notes", title: "Notes", created: ago(20), topics: [], edges: [], about: new Map() }] as never, [{ chatId: "one", at: ago(3), concepts: [] }], now)!;
	const moments = Array.from({ length: 90 }, (_, i) => sky.size * i / 89), places = Array.from({ length: 400 }, (_, i) => [i % 20 - 9.5, Math.floor(i / 20) - 9.5].map(n => n / 9.5 * sky.radius));
	const folders = { one: { subject: "physics", path: ["Physics"] }, two: { subject: "physics", path: ["Physics", "Motion"] } }, { subjects, borders, ...before } = sky;
	const study = { concepts: [], timeline: [], mix: [], confident: 0, misses: 0 };
	return { study: { ...study, sky, folders }, before: { ...study, sky: before }, places: places.map(([x, y]) => [x, y, lessonAt(sky, x!, y!)]), moments: moments.map(at => {
		const angle = dialAngle(sky, at), counts = [undefined, subjects.find(s => s.id === "physics")!.lessons].map(only => skyCounts(sky, at, only));
		return { at, angle, position: dialPosition(sky, Math.cos(angle), Math.sin(angle)), replay: replayAt(sky, at / sky.size), counts: counts.map(c => [c.ideas, c.started, c.topics]),
			levels: topics.map(t => levelAt(sky.lessons.find(l => l.id === "one")!.topics.find(s => s.id === t.id)!, at) ?? "") };
	}), dates: Array.from({ length: sky.size + 1 }, (_, slot) => studyDate(slotDate(sky, slot).getTime())), away: daysUntil(sky, "2026-12-24", new Date()) };
});
console.log(JSON.stringify(readings));
' > "$SKY"
cd ios
{
  echo 'import Foundation'
  for model in SessionProgress RetentionHistory NextStep StudyHistory; do
    sed -n "/^struct $model: /,/^}/p" Study.swift
  done
  echo 'enum SessionTargetPicker {'
  sed -n '/^    static var formatter: DateFormatter {/,/^    }/p' Study.swift
  echo '}'
  sed -n '/^extension StudyHistory {/,/^}/p' Study.swift
  sed -n '/^typealias Sky/p; /^private let turn/p; /^enum SkyFocus: /,/^}/p; /^extension Sky {/,/^}/p; /^extension Sky.Lesson/p; /^extension Sky.Topic {/,/^}/p' Sky.swift
  sed -n '/^private extension SessionProgress {/,/^}/p; /^private extension \[SessionProgress\] {/,/^}/p' ProgressScreen.swift
  cat <<'SWIFT'
struct Reading: Decodable {
    struct Moment: Decodable { let at, angle, position, replay: Double; let counts: [[Int]]; let levels: [String] }
    let study, before: StudyHistory
    let places: [[Double]]
    let moments: [Moment]
    let dates: [String]
    let away: Int
}
let readings = try JSONDecoder().decode([Reading].self, from: Data(contentsOf: URL(fileURLWithPath: ProcessInfo.processInfo.environment["SKY"]!)))
precondition(readings.map(\.study.sky!.unit) == [1, 7])
for reading in readings {
    let sky = reading.study.sky!, lesson = sky.lessons.first { $0.id == "one" }!
    precondition(Set(sky.lessons.map(\.kind)) == ["lesson", "notes", "other"] && lesson.study.map(\.id) == ["a", "b"] && lesson.target == "2026-04-20")
    precondition(sky.ideas.count == 30 && sky.ideas.filter { $0.topic != nil }.count == 1 && sky.links.count == 1 && sky.marks.first?.lessons == ["one"])
    let physics = sky.areas.first { $0.id == "physics" }!, old = reading.before.sky!
    precondition(physics.name == "Physics" && physics.lessons.map { sky.lessons[$0].id } == ["one", "two"] && sky.areas.count == 3)
    precondition(sky.borders!.allSatisfy { $0.count == 4 } && !sky.borders!.isEmpty)
    precondition(reading.places.allSatisfy { Double(sky.lesson($0[0], $0[1])) == $0[2] })
    precondition(reading.study.members("physics") == ["one", "two"] && reading.study.label("two", "Two") == "Two · Physics › Motion" && reading.study.label("src_1", "Notes") == "Notes")
    // Reports from before the subjects show every lesson on its own.
    precondition(old.areas.map(\.lessons) == old.lessons.indices.map { [$0] } && reading.before.folder("one") == nil && reading.before.members("physics").isEmpty)
    for moment in reading.moments {
        func same(_ a: Double, _ b: Double) -> Bool { abs(a - b) < 1e-9 }
        let counts = [[], physics.lessons].map { sky.counts(moment.at, $0) }
        precondition(same(sky.angle(moment.at), moment.angle) && same(sky.position(cos(moment.angle), sin(moment.angle)), moment.position))
        precondition(same(sky.replay(moment.at / Double(sky.size)), moment.replay))
        precondition(counts.map { [$0.ideas, $0.started, $0.topics] } == moment.counts)
        precondition(lesson.topics.map { $0.level(moment.at) ?? "" } == moment.levels)
    }
    precondition(reading.dates.indices.map { SessionTargetPicker.formatter.string(from: sky.date($0)) } == reading.dates)
    precondition(Sky.days(until: "2026-12-24") == reading.away)
}
print("The phone reads the sky like the desktop")
let checkPair = #"""
[{"id":"paused","title":"Paused","paused":true,"rated":1,"delayed":1,"independent":0,"topics":[],
  "next":{"label":"Follow-up check","title":"Mutex","ready":true,"followUp":true,"due":1790000000000}},
 {"id":"active","title":"Active","rated":1,"delayed":1,"independent":0,"topics":[],
  "next":{"label":"Follow-up check","title":"Induction","ready":true,"followUp":true,"due":1790000001000}}]
"""#
let decodedPair = try JSONDecoder().decode([SessionProgress].self, from: Data(checkPair.utf8))
precondition(decodedPair.check?.id == "active")
SWIFT
} | swift -
