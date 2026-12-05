import test from "node:test";
import assert from "node:assert/strict";
import {
  bundesligaSeasonStart,
  canonicalBundesligaClub,
  parseOpenLigaDbGoals,
  semanticGoalKey,
} from "../src/utils/openLigaDbFallback.js";

test("2026/27 season uses start year in both December and January", () => {
  assert.equal(bundesligaSeasonStart("20261205"), 2026);
  assert.equal(bundesligaSeasonStart("20270109"), 2026);
});

test("OpenLigaDB fallback imports real scorers, scores, penalties and own goals", () => {
  const match = {
    matchID: 54321,
    matchDateTimeUTC: "2026-12-05T14:30:00Z",
    team1: { teamId: 1, teamName: "SC Freiburg" },
    team2: { teamId: 2, teamName: "TSG 1899 Hoffenheim" },
    goals: [
      { goalID: 10, scoreTeam1: 1, scoreTeam2: 0, matchMinute: 30, goalGetterName: "Testspieler", isPenalty: true },
      { goalID: 11, scoreTeam1: 1, scoreTeam2: 1, matchMinute: 43, goalGetterName: "Beispielspieler", isOwnGoal: true },
    ],
  };
  const goals = parseOpenLigaDbGoals([match], "20261205");
  assert.equal(goals.length, 2);
  assert.equal(goals[0].action.score, "1:0");
  assert.equal(goals[0].action.penalty, true);
  assert.equal(goals[0].action.assist, null);
  assert.equal(goals[1].action.score, "1:1");
  assert.equal(goals[1].action.ownGoal, true);
  assert.match(goals[0].action.key, /^openligadb-54321:goal:10$/);
  assert.equal(parseOpenLigaDbGoals([match], "20261206").length, 0);
});

test("semantic goal keys prevent doubles across ESPN and OpenLigaDB naming", () => {
  const ESPN = semanticGoalKey("20261205", "Sport-Club Freiburg", "TSG Hoffenheim", "1:0");
  const OpenLiga = semanticGoalKey("20261205", "SC Freiburg", "TSG 1899 Hoffenheim", "1:0");
  assert.equal(ESPN, OpenLiga);
  assert.notEqual(ESPN, semanticGoalKey("20261205", "SC Freiburg", "TSG Hoffenheim", "2:0"));
  assert.equal(canonicalBundesligaClub("FC Bayern München"), "bayern");
  assert.equal(canonicalBundesligaClub("Bayern Munich"), "bayern");
});
