#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
{
  echo 'import Foundation'
  sed -n '/^struct LessonSource: /,/^}/p' LessonSources.swift
  sed -n '/^struct GoalLibrary: /,/^}/p' PerformanceGoals.swift
  cat <<'SWIFT'
let json = #"""
{"revision":"r","selected":"g","goals":[{"id":"g","task":"Write","criteria":"Clarity","conditions":"No hints","days":7,
"sources":[{"path":"/Study","directory":true}],"unavailable":["/Study"],
"next":"Resume whole task","pending":"chat_a","attempts":[{"at":1790000000000,"strategy":"Outline","result":"pending","evidence":"Resume","id":"chat_a","chatId":"chat_a"}],
"sessions":[{"chatId":"chat_b","at":1790000000000,"kind":"coach","focus":"Structure"}],
"comparison":[{"source":"Self-report","strategy":"Outline","count":2,"independent":1,"delayed":1,"retained":1}]}]}
"""#
let library = try JSONDecoder().decode(GoalLibrary.self, from: Data(json.utf8))
let goal = library.goals.first!
precondition(goal.id == library.selected && goal.pending == goal.attempts.first?.chatId)
precondition(goal.sessions.first?.kind == "coach" && goal.comparison.first?.independent == 1)
precondition(goal.sources?.first?.directory == true && goal.unavailable == ["/Study"])
precondition(goal.sources?.first?.payload["path"] as? String == "/Study")
print("Performance goal history, linked sessions and comparisons decoded")
SWIFT
} | swift -
