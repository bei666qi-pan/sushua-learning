export type PaperConstraint = { type?: string; chapter?: string; conceptId?: string; difficulty?: 1|2|3|4|5; count: number };
export type SolvableQuestion = { id: string; type: string; chapter?: string; conceptIds: string[]; difficulty: 1|2|3|4|5 };
export type PaperSolveResult = { status: "solved"; questionIds: string[] } | { status: "unsatisfied"; conflicts: Array<{ constraint: PaperConstraint; available: number }> };
export interface PaperSolver { solve(input: { questions: SolvableQuestion[]; constraints: PaperConstraint[] }): PaperSolveResult; }

/** Deterministic P0 adapter. A selected question contributes to every matching constraint. */
export function createDeterministicPaperSolver(): PaperSolver {
  return { solve({ questions, constraints }) {
    const conflicts = constraints.flatMap((constraint) => { const available = questions.filter((question) => matches(question, constraint)).length; return available < constraint.count ? [{ constraint, available }] : []; });
    if (conflicts.length) return { status: "unsatisfied", conflicts };
    const selected = new Set<string>();
    while (!constraints.every((constraint) => count(questions, selected, constraint) >= constraint.count)) {
      const candidate = questions.filter((question) => !selected.has(question.id)).map((question) => ({ question, gain: constraints.filter((constraint) => matches(question, constraint) && count(questions, selected, constraint) < constraint.count).length })).sort((a, b) => b.gain - a.gain || a.question.id.localeCompare(b.question.id))[0];
      if (!candidate || candidate.gain === 0) return { status: "unsatisfied", conflicts: constraints.filter((constraint) => count(questions, selected, constraint) < constraint.count).map((constraint) => ({ constraint, available: count(questions, selected, constraint) })) };
      selected.add(candidate.question.id);
    }
    return { status: "solved", questionIds: [...selected] };
  } };
}
function count(questions: SolvableQuestion[], selected: Set<string>, constraint: PaperConstraint) { return questions.filter((question) => selected.has(question.id) && matches(question, constraint)).length; }
function matches(question: SolvableQuestion, constraint: PaperConstraint) { return (!constraint.type || question.type === constraint.type) && (!constraint.chapter || question.chapter === constraint.chapter) && (!constraint.conceptId || question.conceptIds.includes(constraint.conceptId)) && (!constraint.difficulty || question.difficulty === constraint.difficulty); }
