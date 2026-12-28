/-!
A late first mate turn's cut copy on Claude, from its first message to the end of the turn
(`ClaudeRollingSession.backToWhole`; docs/claude-client.md, "A late turn's cut copy").

The states are the session's, the moves are what can happen while the turn is open. A stop, a
quit and a client that never starts are left out. `claudeLeftCopy.bounded.test.ts` runs the same
moves on the session that ships; this file proves the rules of the states alone.

Check it with `lean src/core/claude/claudeLeftCopy.lean`.
-/

namespace LeftCopy

abbrev Msg := Nat

inductive Where
  /-- The provider has answered nothing in the copy yet. -/
  | copy
  /-- The copy was refused; its client is stopped and still going. -/
  | leaving
  /-- The turn goes on in the whole conversation. -/
  | whole
  /-- The turn ended. -/
  | over
  deriving DecidableEq

inductive Told
  | failure
  | answer
  deriving DecidableEq

structure State where
  at_ : Where := .copy
  /-- Every message of the turn, in the order it came. -/
  sent : List Msg := []
  /-- What the session sent into the whole conversation. -/
  whole : List Msg := []
  /-- What the owner serves again, whole, in a turn of its own. -/
  back : List Msg := []
  failed : Bool := false
  told : List Told := []

inductive Move
  | message (m : Msg)
  /-- An outage or a time limit ends a request in the copy, before the provider refused it. -/
  | outage
  | refused
  /-- Anything the copy's client says once the copy is left: an answer, a refusal, idle. -/
  | oldSays
  | oldGone
  | answered

def step (s : State) : Move → State
  | .message m => match s.at_ with
    | .copy | .leaving => { s with sent := s.sent ++ [m] }
    | .whole => { s with sent := s.sent ++ [m], whole := s.whole ++ [m] }
    | .over => s
  | .outage => match s.at_ with
    | .copy => { s with failed := true, told := s.told ++ [.failure] }
    | _ => s
  | .refused => match s.at_, s.failed with
    | .copy, true => { s with at_ := .over, back := s.sent, told := s.told ++ [.failure] }
    | .copy, false => { s with at_ := .leaving }
    | _, _ => s
  | .oldSays => s
  | .oldGone => match s.at_ with
    | .leaving => { s with at_ := .whole, whole := s.sent }
    | _ => s
  | .answered => match s.at_ with
    | .whole => { s with at_ := .over, told := s.told ++ [.answer] }
    | _ => s

def run (moves : List Move) : State := moves.foldl step {}

/-- What holds after every move. -/
structure Good (s : State) : Prop where
  copy : s.at_ = .copy → s.whole = [] ∧ s.back = []
  leaving : s.at_ = .leaving → s.whole = [] ∧ s.back = [] ∧ s.failed = false
  whole : s.at_ = .whole → s.whole = s.sent ∧ s.back = [] ∧ s.failed = false
  over : s.at_ = .over →
    (s.failed = false ∧ s.whole = s.sent ∧ s.back = []) ∨
    (s.failed = true ∧ s.whole = [] ∧ s.back = s.sent)
  told : s.failed = false → Told.failure ∉ s.told

theorem good_step (s : State) (h : Good s) (m : Move) : Good (step s m) := by
  obtain ⟨place, sent, whole, back, failed, told⟩ := s
  obtain ⟨h1, h2, h3, h4, h5⟩ := h
  cases m <;> cases place <;> cases failed <;> constructor <;> simp_all [step]

theorem good_run (moves : List Move) : Good (run moves) := by
  have go : ∀ (ms : List Move) (s : State), Good s → Good (ms.foldl step s) := by
    intro ms
    induction ms with
    | nil => intro s h; exact h
    | cons m ms ih => intro s h; exact ih _ (good_step s h m)
  exact go moves {} (by constructor <;> simp)

/-- A turn is failed only by an outage or a time limit, never by the refusal alone. -/
theorem failed_needs_outage (moves : List Move) (h : Move.outage ∉ moves) :
    (run moves).failed = false := by
  have go : ∀ (ms : List Move) (s : State), Move.outage ∉ ms → s.failed = false →
      (ms.foldl step s).failed = false := by
    intro ms
    induction ms with
    | nil => intro s _ hs; exact hs
    | cons m ms ih =>
      intro s hm hs
      simp only [List.mem_cons, not_or] at hm
      refine ih _ hm.2 ?_
      obtain ⟨place, sent, whole, back, failed, told⟩ := s
      cases m <;> cases place <;> simp_all [step]
  exact go moves {} h rfl

/-- Rule 1: with no outage, no order of events tells a failure. -/
theorem no_false_failure (moves : List Move) (h : Move.outage ∉ moves) :
    Told.failure ∉ (run moves).told :=
  (good_run moves).told (failed_needs_outage moves h)

/--
Rule 2: once the turn ended, every message is in exactly one place, once and in its order: the
whole conversation, or the owner's hands to serve there again.
-/
theorem each_message_once (moves : List Move) (h : (run moves).at_ = .over) :
    ((run moves).whole = (run moves).sent ∧ (run moves).back = []) ∨
    ((run moves).whole = [] ∧ (run moves).back = (run moves).sent) := by
  rcases (good_run moves).over h with ⟨_, a, b⟩ | ⟨_, a, b⟩
  · exact .inl ⟨a, b⟩
  · exact .inr ⟨a, b⟩

/-- Rule 3: what the copy's client still says changes nothing, wherever it falls. -/
theorem old_client_unheard (before after : List Move) :
    run (before ++ [.oldSays] ++ after) = run (before ++ after) := by
  simp [run, step]

/-- Rule 4: a refusal in the copy leaves nothing that waits on the old client's words. -/
theorem refusal_ends_or_leaves (s : State) (h : s.at_ = .copy) :
    (step s .refused).at_ = .over ∨ (step (step s .refused) .oldGone).at_ = .whole := by
  obtain ⟨place, sent, whole, back, failed, told⟩ := s
  cases failed <;> simp_all [step]

end LeftCopy

#print axioms LeftCopy.no_false_failure
#print axioms LeftCopy.each_message_once
#print axioms LeftCopy.old_client_unheard
#print axioms LeftCopy.refusal_ends_or_leaves
