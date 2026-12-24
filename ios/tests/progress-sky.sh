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
import { daysUntil, dialAngle, dialPosition, levelAt, replayAt, skyCounts, slotDate } from "./src/core/sky-view.ts";
import { studyDate } from "./src/core/session-target.ts";
const now = new Date(2026, 3, 11, 18).getTime(), day = 86_400_000, ago = (days: number) => now - days * day;
const topic = (id: string, levels: string[]) => ({ id, title: id, mock: id === "mock", level: levels.at(-1) ?? "unscored", practice: 0, struggling: false, attempts: [], next: "Starting point",
	started: levels.length ? ago(38) : undefined, history: levels.map((level, i) => ({ at: ago(36 - i * 9), level })) });
const node = (i: number, chatId: string) => ({ id: "n" + i, name: "", statement: "", aliases: [], createdAt: new Date(ago(38 - i)).toISOString(), provenance: [{ chatId, messageId: "" }] });
const readings = [0, 700].map(older => {
	const nodes = Array.from({ length: 30 }, (_, i) => node(i, ["one", "src_1", "gone"][i % 3]!)), topics = [topic("a", ["weak", "recheck", "confirmed", "weak"]), topic("b", []), topic("mock", ["unscored"])];
	const sky = buildSky({ nodes, chains: [{ id: "x", premises: ["n0"], conclusion: "n1", createdAt: "", provenance: [] }] } as never,
		[{ id: "one", kind: "lesson", title: "One", created: ago(40 + older), topics, edges: [{ from: "a", to: "b" }], about: new Map([["n0", "a"]]), target: "2026-04-20" },
			{ id: "src_1", kind: "notes", title: "Notes", created: ago(20), topics: [], edges: [], about: new Map() }] as never, [{ chatId: "one", at: ago(3), concepts: [] }], now)!;
	const moments = Array.from({ length: 90 }, (_, i) => sky.size * i / 89);
	return { study: { concepts: [], timeline: [], mix: [], confident: 0, misses: 0, sky }, moments: moments.map(at => {
		const angle = dialAngle(sky, at), counts = skyCounts(sky, at);
		return { at, angle, position: dialPosition(sky, Math.cos(angle), Math.sin(angle)), replay: replayAt(sky, at / sky.size), counts: [counts.ideas, counts.started, counts.topics],
			levels: topics.map(t => levelAt(sky.lessons.find(l => l.id === "one")!.topics.find(s => s.id === t.id)!, at) ?? "") };
	}), dates: Array.from({ length: sky.size + 1 }, (_, slot) => studyDate(slotDate(sky, slot).getTime())), away: daysUntil(sky, "2026-12-24", new Date()) };
});
console.log(JSON.stringify(readings));
' > "$SKY"
cd ios
{
  echo 'import Foundation'
  for model in SessionProgress RetentionHistory StudyHistory; do
    sed -n "/^struct $model: /,/^}/p" Study.swift
  done
  echo 'enum SessionTargetPicker {'
  sed -n '/^    static var formatter: DateFormatter {/,/^    }/p' Study.swift
  echo '}'
  sed -n '/^typealias Sky/p; /^private let turn/p; /^extension Sky {/,/^}/p; /^extension Sky.Lesson/p; /^extension Sky.Topic {/,/^}/p' Sky.swift
  cat <<'SWIFT'
struct Reading: Decodable {
    struct Moment: Decodable { let at, angle, position, replay: Double; let counts: [Int]; let levels: [String] }
    let study: StudyHistory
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
    for moment in reading.moments {
        func same(_ a: Double, _ b: Double) -> Bool { abs(a - b) < 1e-9 }
        let counts = sky.counts(moment.at)
        precondition(same(sky.angle(moment.at), moment.angle) && same(sky.position(cos(moment.angle), sin(moment.angle)), moment.position))
        precondition(same(sky.replay(moment.at / Double(sky.size)), moment.replay))
        precondition([counts.ideas, counts.started, counts.topics] == moment.counts)
        precondition(lesson.topics.map { $0.level(moment.at) ?? "" } == moment.levels)
    }
    precondition(reading.dates.indices.map { SessionTargetPicker.formatter.string(from: sky.date($0)) } == reading.dates)
    precondition(Sky.days(until: "2026-12-24") == reading.away)
}
print("The phone reads the sky like the desktop")
SWIFT
} | swift -
