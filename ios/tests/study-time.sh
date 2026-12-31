#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
{
  echo 'import Foundation'
  sed -n '/^struct StudyMeter {/,/^}/p' StudyTime.swift
  for model in SessionProgress RetentionHistory NextStep StudyHistory; do sed -n "/^struct $model: /,/^}/p" Study.swift; done
  cat <<'SWIFT'
var at = Date(timeIntervalSince1970: 1_800_000_000), touched = at, meter = StudyMeter(at)
/// What this many seconds add, and in how many reports.
func run(_ seconds: Int, busy: Bool = false) -> (total: Int, reports: Int) {
    var sent: [Int] = []
    for _ in 0..<seconds / 5 {
        at += 5
        meter.beat(at, touched: touched, busy: busy)
        if let report = meter.take(ending: false) { sent.append(report) }
    }
    if let rest = meter.take(ending: true) { sent.append(rest) }
    return (sent.reduce(0, +), sent.count)
}
precondition(run(120) == (120, 2))
precondition(run(600).total == 55, "without a touch it ends after three minutes")
precondition(run(120, busy: true).total == 120, "listening and dictating need no touch")
at += 3600
precondition(run(5, busy: true).total == 0, "the device slept")

let json = #"""
{"concepts":[],"timeline":[],"mix":[],"confident":0,"misses":0,"proof":{"verdict":"early","title":"Too early","note":"1 of 10","method":"Compared","pairs":1,"needed":10,
"gain":{"mean":26},"blind":{"pairs":0,"answers":0},"later":{"count":1,"alone":0,"week":0,"weekAlone":0},"waiting":1,
"facts":[{"label":"Solved alone","value":"0 of 1"},{"label":"Pace","value":"Behind","note":"21 left"}],
"topics":[{"id":"c/a","title":"Rates","session":"Units","first":{"at":1790000000000,"score":45},"later":{"at":1790200000000,"score":71,"alone":false,"days":2}},
{"id":"c/b","title":"Speed","session":"Units","first":{"at":1790000000000,"score":0}}],
"results":[{"id":"r","at":1790000000000,"date":"2027-02-01","name":"Exam","percent":72.5,"passed":true},{"id":"q","at":1790000000000,"date":"2027-01-01","name":"Mock","percent":80}]}}
"""#
let proof = try JSONDecoder().decode(StudyHistory.self, from: Data(json.utf8)).proof!
precondition(proof.topics[0].later?.score == 71 && proof.topics[1].later == nil && proof.facts[1].note == "21 left")
precondition(proof.results[0].outcome.hasSuffix("%, Passed") && proof.results[1].outcome == "80%")
let old = try JSONDecoder().decode(StudyHistory.self, from: Data(#"{"concepts":[],"timeline":[],"mix":[],"confident":0,"misses":0}"#.utf8))
precondition(old.proof == nil, "an older server sends none")
print("Active study time, the proof and real results passed")
SWIFT
} | swift -
