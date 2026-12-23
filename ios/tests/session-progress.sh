#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
{
  echo 'import Foundation'
  for model in SessionProgress RetentionHistory StudyHistory; do
    sed -n "/^struct $model: /,/^}/p" Study.swift
  done
  cat <<'SWIFT'
let decoder = JSONDecoder()
let legacy = #"{"concepts":[],"timeline":[],"mix":[],"confident":0,"misses":0}"#
let old = try decoder.decode(StudyHistory.self, from: Data(legacy.utf8))
precondition(old.sessions == nil && old.cards == nil)
let payload = #"""
{"concepts":[],"timeline":[],"mix":[],"confident":0,"misses":0,
"cards":{"reviews":5,"rated":2,"active":4,"again":1},
"sessions":[{"id":"a","title":"Rates","targetDate":"2027-02-01","targetReached":false,"rated":1,"delayed":1,"independent":0,"score":0,"confidence":80,
"next":{"label":"Final check","reason":"Last study day","title":"Rates","ready":false,"followUp":true,"due":1790000000000},
"topics":[{"id":"t","title":"Rates","checks":2,"attempts":[
{"id":"c","kind":"One-week check","result":"missed","at":1788000000000,"confidence":80,"score":0,"change":-25,"elapsed":7,"gap":1432},
{"id":"b","kind":"Fresh application","result":"Skipped","at":1786000000000}]}]}]}
"""#
let history = try decoder.decode(StudyHistory.self, from: Data(payload.utf8))
let session = history.sessions!.first!
precondition(history.cards?.again == 1 && session.independent == 0 && session.next?.ready == false && session.next?.followUp == true)
precondition(session.targetDate == "2027-02-01" && session.targetReached == false && session.next?.reason == "Last study day")
let attempts = session.topics.first!.attempts
precondition(attempts.first?.score == 0 && attempts.first?.change == -25 && attempts.last?.score == nil)
print("Session progress, zero scores, cards and legacy payloads decoded")
SWIFT
} | swift -
