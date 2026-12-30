#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
{
  echo 'import Foundation'
  sed -n '/^    struct Plan: /,/^    }$/p' Client.swift
  for model in SessionProgress RetentionHistory NextStep StudyHistory; do
    sed -n "/^struct $model: /,/^}/p" Study.swift
  done
  cat <<'SWIFT'
let decoder = JSONDecoder()
let oldPlan = try decoder.decode(Plan.self, from: Data(#"{"nodes":[],"edges":[]}"#.utf8))
precondition(oldPlan.readiness == nil)
let testReport = #"{"topics":[{"id":"a","title":"Rates","level":"weak","score":0,"practice":1,"mock":false,"struggling":false,"attempts":[{"at":18,"kind":"Starting point","result":"missed","score":0}],"next":"After practice"}],"ended":false,"pending":false,"weakest":"a"}"#
var plan = oldPlan
plan.readiness = try decoder.decode(Plan.Readiness.self, from: Data(testReport.utf8))
plan.canStudy = true
let encoded = try JSONEncoder().encode(plan)
let rendered = try JSONSerialization.jsonObject(with: encoded) as! [String: Any]
precondition(rendered["canStudy"] as? Bool == true)
let saved = try decoder.decode(Plan.self, from: encoded)
precondition(saved.readiness?.weakest == "a" && saved.readiness?.topics.first?.attempts.first?.score == 0)
let legacy = #"{"concepts":[],"timeline":[],"mix":[],"confident":0,"misses":0}"#
let old = try decoder.decode(StudyHistory.self, from: Data(legacy.utf8))
precondition(old.sessions == nil && old.cards == nil && old.sky == nil && old.next == nil)
let payload = #"""
{"concepts":[],"timeline":[],"mix":[],"confident":0,"misses":0,
"next":[{"kind":"check","id":"a","label":"Final check","title":"Rates","lesson":"Pharmacokinetics","reason":"Last study day","note":"Set aside","question":"q","action":"Take the check"},
{"kind":"practice","id":"a","label":"Mixed practice","title":"Rates","reason":"Mix 4 saved ideas","action":"Start practice"},
{"kind":"reasoning","label":"Reasoning review","title":"Connect ideas","reason":"4 ready","action":"Start review"}],
"cards":{"reviews":5,"rated":2,"active":4,"again":1},
"sessions":[{"id":"a","title":"Rates","paused":true,"targetDate":"2027-02-01","targetReached":false,"rated":1,"delayed":1,"independent":0,"score":0,"confidence":80,
"next":{"label":"Final check","reason":"Last study day","title":"Rates","ready":false,"followUp":true,"due":1790000000000},
"topics":[{"id":"t","title":"Rates","checks":2,"attempts":[
{"id":"c","kind":"One-week check","result":"missed","at":1788000000000,"confidence":80,"score":0,"change":-25,"elapsed":7,"gap":1432},
{"id":"b","kind":"Fresh application","result":"Skipped","at":1786000000000}]}]}]}
"""#
let history = try decoder.decode(StudyHistory.self, from: Data(payload.utf8))
let session = history.sessions!.first!
precondition(history.next?.map(\.kind) == ["check", "practice", "reasoning"] && history.next?.first?.question == "q" && history.next?.last?.id == nil)
precondition(session.paused == true && session.teaching == nil && session.efficiency == nil && history.efficiency == nil)
var lesson = (try JSONSerialization.jsonObject(with: Data(payload.utf8)) as! [String: Any])["sessions"] as! [[String: Any]]
let measured: [String: Any] = ["topics": 1, "answers": 4, "gain": -20, "timedAnswers": 4, "timedTopics": 1,
                               "timedMs": 480000, "perTen": -50, "perHour": -150]
lesson[0]["efficiency"] = measured
lesson[0]["teaching"] = ["mode": "compare", "revision": 1,
    "rows": [["method": "example", "solved": 0, "scored": 1, "total": 2, "efficiency": measured]],
    "trials": [["id": "t", "title": "Rates", "method": "example", "baseline": 20,
                "result": ["independent": false, "score": 0, "hours": 24]],
               ["id": "b", "title": "Time", "method": "example", "baseline": 0]]]
let comparison = try decoder.decode(SessionProgress.self, from: JSONSerialization.data(withJSONObject: lesson[0]))
precondition(comparison.teaching?.mode == "compare" && comparison.teaching?.revision == 1)
precondition(comparison.teaching?.rows.first?.scored == 1 && comparison.teaching?.trials.first?.result?.score == 0)
precondition(comparison.teaching?.trials.last?.result == nil)
precondition(comparison.efficiency?.perTen == -50 && comparison.teaching?.rows.first?.efficiency?.perHour == -150)
precondition(history.cards?.again == 1 && session.independent == 0 && session.next?.ready == false && session.next?.followUp == true)
precondition(session.targetDate == "2027-02-01" && session.targetReached == false && session.next?.reason == "Last study day")
let attempts = session.topics.first!.attempts
precondition(attempts.first?.score == 0 && attempts.first?.change == -25 && attempts.last?.score == nil)
print("Session progress, zero scores, cards and legacy payloads decoded")
SWIFT
} | swift -
