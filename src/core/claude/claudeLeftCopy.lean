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
  /-- An outage or a time limit, in its own words. -/
  | outage
  /-- The provider's refusal of the copy. -/
  | refusal
  | answer
  deriving DecidableEq

structure State where
  /-- An earlier turn failed in the copy, so only the copy holds what that turn read. -/
  lost : Bool := false
  at_ : Where := .copy
  /-- Every message of the turn, in the order it came. -/
  sent : List Msg := []
  /-- What the session sent into the whole conversation. -/
  whole : List Msg := []
  /-- What the owner serves again, whole, in a turn of its own. -/
  back : List Msg := []
  /-- An outage or a time limit ended a request of this turn. -/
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
    | .copy => { s with failed := true, told := s.told ++ [.outage] }
    | _ => s
  | .refused => match s.at_, s.failed, s.lost with
    | .copy, true, _ => { s with at_ := .over, back := s.sent }
    | .copy, false, true => { s with at_ := .over, back := s.sent, told := s.told ++ [.refusal] }
    | .copy, false, false => { s with at_ := .leaving }
    | _, _, _ => s
  | .oldSays => s
  | .oldGone => match s.at_ with
    | .leaving => { s with at_ := .whole, whole := s.sent }
    | _ => s
  | .answered => match s.at_ with
    | .whole => { s with at_ := .over, told := s.told ++ [.answer] }
    | _ => s

def run (lost : Bool) (moves : List Move) : State := moves.foldl step { lost }

/-- What holds after every move. -/
structure Good (s : State) : Prop where
  copy : s.at_ = .copy → s.whole = [] ∧ s.back = []
  leaving : s.at_ = .leaving → s.whole = [] ∧ s.back = [] ∧ s.failed = false ∧ s.lost = false
  whole : s.at_ = .whole → s.whole = s.sent ∧ s.back = [] ∧ s.failed = false ∧ s.lost = false
  over : s.at_ = .over →
    (s.failed = false ∧ s.lost = false ∧ s.whole = s.sent ∧ s.back = []) ∨
    ((s.failed = true ∨ s.lost = true) ∧ s.whole = [] ∧ s.back = s.sent)
  outage : Told.outage ∈ s.told ↔ s.failed = true
  refusal : Told.refusal ∈ s.told ↔ s.at_ = .over ∧ s.failed = false ∧ s.lost = true

theorem good_step (s : State) (h : Good s) (m : Move) : Good (step s m) := by
  obtain ⟨lost, place, sent, whole, back, failed, told⟩ := s
  obtain ⟨h1, h2, h3, h4, h5, h6⟩ := h
  cases m <;> cases place <;> cases failed <;> cases lost <;> constructor <;> simp_all [step]

theorem good_run (lost : Bool) (moves : List Move) : Good (run lost moves) := by
  have go : ∀ (ms : List Move) (s : State), Good s → Good (ms.foldl step s) := by
    intro ms
    induction ms with
    | nil => intro s h; exact h
    | cons m ms ih => intro s h; exact ih _ (good_step s h m)
  exact go moves { lost } (by constructor <;> simp)

theorem lost_stays (lost : Bool) (moves : List Move) : (run lost moves).lost = lost := by
  have go : ∀ (ms : List Move) (s : State), (ms.foldl step s).lost = s.lost := by
    intro ms
    induction ms with
    | nil => intro s; rfl
    | cons m ms ih =>
      intro s
      refine (ih _).trans ?_
      obtain ⟨lost, place, sent, whole, back, failed, told⟩ := s
      cases m <;> cases place <;> cases failed <;> cases lost <;> rfl
  exact go moves { lost }

/-- A turn is failed only by an outage or a time limit, never by the refusal alone. -/
theorem failed_needs_outage (lost : Bool) (moves : List Move) (h : Move.outage ∉ moves) :
    (run lost moves).failed = false := by
  have go : ∀ (ms : List Move) (s : State), Move.outage ∉ ms → s.failed = false →
      (ms.foldl step s).failed = false := by
    intro ms
    induction ms with
    | nil => intro s _ hs; exact hs
    | cons m ms ih =>
      intro s hm hs
      simp only [List.mem_cons, not_or] at hm
      refine ih _ hm.2 ?_
      obtain ⟨lost, place, sent, whole, back, failed, told⟩ := s
      cases m <;> cases place <;> cases lost <;> simp_all [step]
  exact go moves { lost } h rfl

/-- Rule 1: with no failure in the copy before the refusal, no order of events tells one. -/
theorem no_false_failure (moves : List Move) (h : Move.outage ∉ moves) :
    Told.outage ∉ (run false moves).told ∧ Told.refusal ∉ (run false moves).told := by
  have good := good_run false moves
  refine ⟨fun t => ?_, fun t => ?_⟩
  · have := good.outage.mp t
    simp [failed_needs_outage false moves h] at this
  · have := (good.refusal.mp t).2.2
    simp [lost_stays] at this

/--
Rule 2: once the turn ended, every message is in exactly one place, once and in its order: the
whole conversation, or the owner's hands to serve there again.
-/
theorem each_message_once (lost : Bool) (moves : List Move) (h : (run lost moves).at_ = .over) :
    ((run lost moves).whole = (run lost moves).sent ∧ (run lost moves).back = []) ∨
    ((run lost moves).whole = [] ∧ (run lost moves).back = (run lost moves).sent) := by
  rcases (good_run lost moves).over h with ⟨_, _, a, b⟩ | ⟨_, a, b⟩
  · exact .inl ⟨a, b⟩
  · exact .inr ⟨a, b⟩

/-- Rule 3: what the copy's client still says changes nothing, wherever it falls. -/
theorem old_client_unheard (lost : Bool) (before after : List Move) :
    run lost (before ++ [.oldSays] ++ after) = run lost (before ++ after) := by
  simp [run, step]

/-- Rule 4: a refusal in the copy leaves nothing that waits on the old client's words. -/
theorem refusal_ends_or_leaves (s : State) (h : s.at_ = .copy) :
    (step s .refused).at_ = .over ∨ (step (step s .refused) .oldGone).at_ = .whole := by
  obtain ⟨lost, place, sent, whole, back, failed, told⟩ := s
  cases failed <;> cases lost <;> simp_all [step]

/-- Rule 5: a turn an outage or a time limit failed never tells the copy's refusal over it. -/
theorem first_failure_stands (lost : Bool) (moves : List Move)
    (h : Told.outage ∈ (run lost moves).told) : Told.refusal ∉ (run lost moves).told := by
  have good := good_run lost moves
  intro t
  have := (good.refusal.mp t).2.1
  simp [good.outage.mp h] at this

end LeftCopy

#print axioms LeftCopy.no_false_failure
#print axioms LeftCopy.each_message_once
#print axioms LeftCopy.old_client_unheard
#print axioms LeftCopy.refusal_ends_or_leaves
#print axioms LeftCopy.first_failure_stands
