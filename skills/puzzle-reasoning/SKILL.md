---
name: puzzle-reasoning
description: 逻辑、约束、排序、组合、计数、数学推理、代码谜题。把题面约束显式建模，用 Python 枚举/回溯/验证；多路子代理独立求解；不凭直觉跳过约束。
---

# Puzzle & Constraint Reasoning

Use for logic puzzles, constraint puzzles, ordering/assignment/counting, arithmetic/unit transformations, coding riddles (not ciphertext byte tasks — those use crypto-analysis).

## Method

1. Restate the puzzle in variables, domains and constraints. Note whether the question asks for one value, all solutions, a count, or a proof.
2. If a fact/source is needed for a named entity, resolve that with web-research first; reasoning alone cannot invent external facts.
3. Write a Python script in the current working directory to enumerate/backtrack/solve and verify the requested property. Use exact arithmetic/fractions where appropriate; avoid rounding too early.
4. Check edge cases: duplicates, off-by-one, equality vs strict inequality, units, order of operations, negative/zero, whether a value is unique or multiple solutions.
5. If there are independent branches or the puzzle is large, spawn 2–3 subagents with disjoint assignments (e.g. one formalizes constraints, one brute-forces, one independently verifies the resulting candidate). Do not let all subagents run the same script/interpretation.
6. Verify the final candidate by plugging it back into **every** clue or by an independent second method. If multiple solutions, answer exactly what was asked (count/all/list vs one).
7. Report the result in the first line; brief reasoning/verification after. If genuinely underdetermined, give the best-supported concrete answer and state the unresolved clue after it, not as a refusal.

## Guardrails

- Do not guess a solved value from memory when a short script can verify it. Do not count with a language model's intuition.
- Do not overfit to an example; build a general predicate from the literal wording.
- Time-aware: stop optional exploration when a verification is already sufficient; at FINAL CONTEXT deliver the best concrete value.
