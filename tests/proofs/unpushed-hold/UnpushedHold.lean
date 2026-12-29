/-!
# A merge, and the commits another computer holds

The written design of one exchange, checked by Lean (issue #3132,
`docs/delivery-rigor.md`, "The unpushed commits are a typed reading").
A task's working copy is on a computer that runs work.
The home merges the version that was pushed, and first asks that computer
which commits its copy holds past it.

The rule: **once the home has read commits past a version, it merges that
version only after a later read at which the copy there held none past it.**
`merged_only_after_a_clear_copy` states it, for every order of pushes, looks
and merges, and for a computer that updates, goes out of reach, loses its copy
or has a git that cannot compare the two at any point between them.

This file proves the design, never the TypeScript.
`cases.jsonl`, written by `main` below, ties the two at one step only: a merge
of one pushed version, from each hold, for each way that computer can stand.
Two tests replay those merges on the real code:
`src/core/helper/workingCopies.test.ts` the reply, and
`src/core/orchestrator/changeMerge.unpushed.bounded.test.ts` the home's reading of it and the merge,
which also follows some of them with a second try.
No case replays a push or a look after a turn (`Step.push`, `Step.look`), nor the arbitrary orders the proofs cover.

Check it, and write the cases again after a change, from this folder:

    lean UnpushedHold.lean
    lean --run UnpushedHold.lean > cases.jsonl
-/

namespace UnpushedHold

abbrev Commit := String

/-! ## The computer there -/

/-- A working copy, by what is true of it and what git there can tell. -/
structure Copy where
  /-- The commit checked out. -/
  tip : Commit
  /-- The commits it truly holds past a version. -/
  past : Commit → List Commit
  /-- Whether git there can compare the checkout with a version. -/
  compares : Commit → Bool
  /-- Nothing lies past the commit that is checked out. -/
  own : past tip = []

/-- What the version of the app there can answer (`src/shared/contract-changes/`). -/
inductive Peer where
  /-- Neither change: it never names unpushed commits. -/
  | beforeUnpushed
  /-- `working-copy-unpushed` alone: a comparison that failed looks like one that found nothing. -/
  | beforeCompared
  /-- `working-copy-compared` too: it says when it made the comparison. -/
  | current
  deriving DecidableEq, Repr

/-- How that computer stands at one moment. -/
structure There where
  inReach : Bool
  /-- The whole read of the copy fails there, so the request is refused. -/
  refuses : Bool
  peer : Peer
  /-- `none`: no copy there, or a checkout git cannot read. -/
  copy : Option Copy

/-- The answer to `inf:working-copy:status`, as far as this rule reads it. -/
structure Reply where
  checkedOut : Option Commit
  /-- `[]` is a field left out. -/
  unpushed : List Commit
  compared : Bool
  deriving DecidableEq

def reply (peer : Peer) (copy : Option Copy) (v : Commit) : Reply :=
  match copy with
  | none => ⟨none, [], false⟩
  | some c =>
    { checkedOut := some c.tip
      unpushed := if c.compares v && peer != .beforeUnpushed then c.past v else []
      compared := c.compares v && peer == .current }

/-! ## The home -/

inductive Answer where
  | ahead (commits : List Commit)
  | clear
  | cannotSay
  deriving DecidableEq

def read (r : Reply) (v : Commit) : Answer :=
  if r.unpushed ≠ [] then .ahead r.unpushed
  else if r.compared || r.checkedOut == some v then .clear
  else .cannotSay

def ask (t : There) (v : Commit) : Answer :=
  if t.inReach && !t.refuses && t.peer != .beforeUnpushed then read (reply t.peer t.copy v) v
  else .cannotSay

/-- The two states of the hold: nothing known, or commits known past one version. -/
inductive Hold where
  | free
  | of (version : Commit) (commits : List Commit)
  deriving DecidableEq

def Hold.stops : Hold → Commit → Bool
  | .free, _ => false
  | .of w _, v => w == v

/-- The hold's moves: commits found hold, a clear answer frees, and no answer changes nothing. -/
def Hold.next (hold : Hold) (v : Commit) : Answer → Hold
  | .ahead commits => .of v commits
  | .clear => .free
  | .cannotSay => hold

/-- What happened, newest first. -/
inductive Entry where
  | pushed (v : Commit)
  | asked (v : Commit) (t : There)
  | sent (v : Commit)

structure Home where
  version : Commit
  hold : Hold
  log : List Entry

inductive Step where
  | push (v : Commit)
  /-- The look after a turn: it reads and saves, and merges nothing. -/
  | look (t : There)
  | merge (t : There)

def wasPushed (v : Commit) : List Entry → Bool
  | [] => false
  | .pushed w :: log => w == v || wasPushed v log
  | _ :: log => wasPushed v log

def step (h : Home) : Step → Home
  -- A push names a commit that was never pushed for this task before.
  | .push v => if wasPushed v h.log then h else { h with version := v, log := .pushed v :: h.log }
  | .look t =>
    { h with hold := h.hold.next h.version (ask t h.version), log := .asked h.version t :: h.log }
  | .merge t =>
    let hold := h.hold.next h.version (ask t h.version)
    let log := .asked h.version t :: h.log
    { h with hold, log := if hold.stops h.version then log else .sent h.version :: log }

def start (v : Commit) : Home := { version := v, hold := .free, log := [.pushed v] }

def run (v : Commit) (steps : List Step) : Home := steps.foldl step (start v)

/-! ## An answer is true of the copy -/

theorem answers_only_when_asked {t : There} {v : Commit} (h : ask t v ≠ .cannotSay) :
    t.peer ≠ .beforeUnpushed ∧ ask t v = read (reply t.peer t.copy v) v := by
  unfold ask at h ⊢
  split at h
  · rename_i can
    simp only [Bool.and_eq_true, bne_iff_ne] at can
    simp [can]
  · exact absurd rfl h

/-- "Nothing ahead" is only ever read off a copy that holds nothing past the version. -/
theorem clear_is_true {t : There} {v : Commit} (h : ask t v = .clear) :
    ∃ c, t.copy = some c ∧ c.past v = [] := by
  obtain ⟨peer, asked⟩ := answers_only_when_asked (t := t) (v := v) (by simp [h])
  rw [asked] at h
  cases hc : t.copy with
  | none => simp [hc, reply, read] at h
  | some c =>
    refine ⟨c, rfl, ?_⟩
    by_cases hp : c.past v = []
    · exact hp
    · by_cases ht : c.tip = v
      · exact ht ▸ c.own
      · cases hv : c.compares v <;> simp [hc, reply, read, hv, hp, ht, peer] at h

/-- Commits the home reads as ahead are the ones the copy holds. -/
theorem ahead_is_true {t : There} {v : Commit} {commits : List Commit}
    (h : ask t v = .ahead commits) :
    ∃ c, t.copy = some c ∧ c.past v = commits ∧ commits ≠ [] := by
  obtain ⟨peer, asked⟩ := answers_only_when_asked (t := t) (v := v) (by simp [h])
  rw [asked] at h
  cases hc : t.copy with
  | none => simp [hc, reply, read] at h
  | some c =>
    refine ⟨c, rfl, ?_⟩
    by_cases hp : c.past v = []
    · by_cases ht : c.tip = v <;> cases hv : c.compares v <;> cases hq : t.peer <;>
        simp [hc, reply, read, hv, hp, ht, hq] at h
    · cases hv : c.compares v
      · by_cases ht : c.tip = v <;> simp [hc, reply, read, hv, ht] at h
      · simp [hc, reply, read, hv, hp, peer] at h
        exact ⟨h, h ▸ hp⟩

/-- A comparison that failed answers nothing, whatever the version of the app there. -/
theorem failed_comparison_cannot_say {t : There} {c : Copy} {v : Commit}
    (copy : t.copy = some c) (failed : c.compares v = false) (elsewhere : c.tip ≠ v) :
    ask t v = .cannotSay := by
  unfold ask
  split
  · simp [copy, reply, read, failed, elsewhere]
  · rfl

/-- An up-to-date computer in reach whose git can compare always settles it. -/
theorem current_computer_settles {t : There} {c : Copy} {v : Commit}
    (reach : t.inReach = true) (answers : t.refuses = false) (current : t.peer = .current)
    (copy : t.copy = some c) (compares : c.compares v = true) :
    ask t v = if c.past v = [] then .clear else .ahead (c.past v) := by
  by_cases hp : c.past v = [] <;>
    simp [ask, reach, answers, current, copy, reply, read, compares, hp]

/-! ## The hold is what was last read of this version -/

/-- Whether the last answer about `v` in a log named commits past it. -/
def owes (v : Commit) : List Entry → Bool
  | [] => false
  | .asked w t :: log =>
    if w = v then
      match ask t v with
      | .ahead _ => true
      | .clear => false
      | .cannotSay => owes v log
    else owes v log
  | _ :: log => owes v log

theorem owes_only_pushed {v : Commit} {log : List Entry}
    (asked : ∀ w t, Entry.asked w t ∈ log → wasPushed w log = true)
    (fresh : wasPushed v log = false) : owes v log = false := by
  have never : ∀ l : List Entry, (∀ t, Entry.asked v t ∉ l) → owes v l = false := by
    intro l
    induction l with
    | nil => intro _; rfl
    | cons e l ih =>
      intro none
      have rest := ih fun t mem => none t (List.mem_cons_of_mem _ mem)
      cases e with
      | asked w t =>
        by_cases hw : w = v
        · exact absurd (hw ▸ List.mem_cons_self) (none t)
        · simp [owes, hw, rest]
      | pushed w => simpa [owes] using rest
      | sent w => simpa [owes] using rest
  exact never log fun t mem => by simp [asked v t mem] at fresh

/-- What every reachable home keeps. -/
structure Sound (h : Home) : Prop where
  version_pushed : wasPushed h.version h.log = true
  asked_pushed : ∀ w t, Entry.asked w t ∈ h.log → wasPushed w h.log = true
  hold_pushed : ∀ w commits, h.hold = .of w commits → wasPushed w h.log = true
  hold_is_last_read : h.hold.stops h.version = owes h.version h.log
  sent_when_free : ∀ newer v older, h.log = newer ++ .sent v :: older → owes v older = false

theorem start_sound (v : Commit) : Sound (start v) where
  version_pushed := by simp [start, wasPushed]
  asked_pushed := by simp [start]
  hold_pushed := by simp [start]
  hold_is_last_read := by simp [start, Hold.stops, owes]
  sent_when_free := by
    intro newer w older h
    cases newer with
    | nil => simp [start] at h
    | cons e rest => simp [start] at h

/-- A read moves the hold and the log together. -/
theorem read_keeps {h : Home} (s : Sound h) (t : There) :
    (h.hold.next h.version (ask t h.version)).stops h.version =
      owes h.version (.asked h.version t :: h.log) := by
  cases ha : ask t h.version with
  | ahead commits => simp [owes, ha, Hold.next, Hold.stops]
  | clear => simp [owes, ha, Hold.next, Hold.stops]
  | cannotSay => simpa [owes, ha, Hold.next] using s.hold_is_last_read

theorem look_sound {h : Home} (s : Sound h) (t : There) : Sound (step h (.look t)) where
  version_pushed := by simpa [step, wasPushed] using s.version_pushed
  asked_pushed := by
    intro w u mem
    simp only [step, List.mem_cons, Entry.asked.injEq] at mem
    simp only [step, wasPushed]
    rcases mem with ⟨rfl, _⟩ | mem
    · exact s.version_pushed
    · exact s.asked_pushed w u mem
  hold_pushed := by
    intro w commits held
    simp only [step, wasPushed] at held ⊢
    cases ha : ask t h.version <;> simp only [ha, Hold.next] at held
    · cases held; exact s.version_pushed
    · cases held
    · exact s.hold_pushed w commits held
  hold_is_last_read := read_keeps s t
  sent_when_free := by
    intro newer v older same
    cases newer with
    | nil => simp [step] at same
    | cons e rest =>
      simp only [step, List.cons_append, List.cons.injEq] at same
      exact s.sent_when_free rest v older same.2

theorem step_sound {h : Home} (s : Sound h) (next : Step) : Sound (step h next) := by
  cases next with
  | look t => exact look_sound s t
  | push v =>
    by_cases again : wasPushed v h.log = true
    · simpa [step, again] using s
    · have fresh : wasPushed v h.log = false := by simpa using again
      have grown : ∀ w, wasPushed w h.log = true → wasPushed w (.pushed v :: h.log) = true :=
        fun w old => by simp [wasPushed, old]
      constructor
      · simp [step, fresh, wasPushed]
      · intro w t mem
        simp only [step, fresh, Bool.false_eq_true, ite_false, List.mem_cons, reduceCtorEq,
          false_or] at mem ⊢
        exact grown w (s.asked_pushed w t mem)
      · intro w commits held
        simp only [step, fresh, Bool.false_eq_true, ite_false] at held ⊢
        exact grown w (s.hold_pushed w commits held)
      · simp only [step, fresh, Bool.false_eq_true, ite_false, owes]
        rw [owes_only_pushed s.asked_pushed fresh]
        cases held : h.hold with
        | free => rfl
        | of w commits =>
          have old := s.hold_pushed w commits held
          by_cases same : w = v
          · simp [same, fresh] at old
          · simp [Hold.stops, same]
      · intro newer w older same
        simp only [step, fresh, Bool.false_eq_true, ite_false] at same
        cases newer with
        | nil => simp at same
        | cons e rest =>
          simp only [List.cons_append, List.cons.injEq] at same
          exact s.sent_when_free rest w older same.2
  | merge t =>
    have looked := look_sound s t
    by_cases stops : (h.hold.next h.version (ask t h.version)).stops h.version = true
    · simpa [step, stops] using looked
    · have goes : (h.hold.next h.version (ask t h.version)).stops h.version = false := by
        simpa using stops
      have none := (read_keeps s t).symm.trans goes
      constructor
      · simpa [step, goes, wasPushed] using s.version_pushed
      · intro w u mem
        simp only [step, goes, Bool.false_eq_true, ite_false, List.mem_cons, reduceCtorEq,
          false_or] at mem
        have old := looked.asked_pushed w u (by simpa [step] using mem)
        simpa [step, goes, wasPushed] using old
      · intro w commits held
        have old := looked.hold_pushed w commits (by simpa [step] using held)
        simpa [step, goes, wasPushed] using old
      · simp only [step, goes, Bool.false_eq_true, ite_false]
        exact none.symm
      · intro newer w older same
        simp only [step, goes, Bool.false_eq_true, ite_false] at same
        cases newer with
        | nil =>
          simp only [List.nil_append, List.cons.injEq, Entry.sent.injEq] at same
          rw [← same.1, ← same.2]
          exact none
        | cons e rest =>
          simp only [List.cons_append, List.cons.injEq] at same
          exact looked.sent_when_free rest w older (by simpa [step] using same.2)

theorem run_sound (v : Commit) (steps : List Step) : Sound (run v steps) := by
  unfold run
  suffices ∀ h, Sound h → Sound (steps.foldl step h) from this _ (start_sound v)
  induction steps with
  | nil => exact fun _ s => s
  | cons next rest ih => exact fun h s => ih _ (step_sound s next)

/-! ## The rule -/

theorem owes_until_clear {v : Commit} {t : There} {commits : List Commit} {before : List Entry}
    (learnt : ask t v = .ahead commits) :
    ∀ between, owes v (between ++ .asked v t :: before) = false →
      ∃ u, Entry.asked v u ∈ between ∧ ask u v = .clear := by
  intro between
  induction between with
  | nil => intro none; simp [owes, learnt] at none
  | cons e rest ih =>
    intro none
    have later : (∃ u, Entry.asked v u ∈ rest ∧ ask u v = .clear) →
        ∃ u, Entry.asked v u ∈ e :: rest ∧ ask u v = .clear :=
      fun ⟨u, mem, clear⟩ => ⟨u, List.mem_cons_of_mem _ mem, clear⟩
    cases e with
    | pushed w => exact later (ih (by simpa [owes] using none))
    | sent w => exact later (ih (by simpa [owes] using none))
    | asked w u =>
      by_cases same : w = v
      · subst same
        cases ha : ask u w with
        | ahead _ => simp [owes, ha] at none
        | clear => exact ⟨u, List.mem_cons_self, ha⟩
        | cannotSay => exact later (ih (by simpa [owes, ha] using none))
      · exact later (ih (by simpa [owes, same] using none))

/--
Once the home has read commits past `v`, it merges `v` only after a later read
at which the copy there held nothing past `v`, in every run from every start.
-/
theorem merged_only_after_a_clear_copy (first : Commit) (steps : List Step)
    {newer between before : List Entry} {v : Commit} {t : There} {commits : List Commit}
    (log : (run first steps).log = newer ++ .sent v :: (between ++ .asked v t :: before))
    (learnt : ask t v = .ahead commits) :
    ∃ u c, Entry.asked v u ∈ between ∧ u.copy = some c ∧ c.past v = [] := by
  have free := (run_sound first steps).sent_when_free newer v _ log
  obtain ⟨u, mem, clear⟩ := owes_until_clear learnt between free
  obtain ⟨c, copy, none⟩ := clear_is_true clear
  exact ⟨u, c, mem, copy, none⟩

/-- The hold does end: a merge that reads a clear copy goes out, whatever was read before. -/
theorem clear_copy_merges (h : Home) {t : There} (clear : ask t h.version = .clear) :
    (step h (.merge t)).log = .sent h.version :: .asked h.version t :: h.log := by
  simp [step, clear, Hold.next, Hold.stops]

/-- A hold on one version never stops the next one. -/
theorem new_version_starts_free {h : Home} (s : Sound h) {v : Commit}
    (fresh : wasPushed v h.log = false) : (step h (.push v)).hold.stops v = false := by
  have := (step_sound s (.push v)).hold_is_last_read
  simp only [step, fresh, Bool.false_eq_true, ite_false, owes] at this ⊢
  rw [this, owes_only_pushed s.asked_pushed fresh]

/-! ## The merges the real code replays -/

/-- A copy at `tip` that holds `ahead` past every other version. -/
def copyAt (tip : Commit) (ahead : List Commit) (compares : Bool) : Copy where
  tip
  past v := if v = tip then [] else ahead
  compares _ := compares
  own := by simp

def copies : List (String × Option Copy) := [
  ("newer commit", some (copyAt "newer" ["newer"] true)),
  ("newer commit, git cannot compare", some (copyAt "newer" ["newer"] false)),
  ("pushed version", some (copyAt "pushed" [] true)),
  ("pushed version, git cannot compare", some (copyAt "pushed" [] false)),
  ("older commit", some (copyAt "started" [] true)),
  ("older commit, git cannot compare", some (copyAt "started" [] false)),
  ("no copy", none)]

def peers : List (String × Peer) := [
  ("before working-copy-unpushed", .beforeUnpushed),
  ("before working-copy-compared", .beforeCompared),
  ("current", .current)]

def holds : List Hold := [.free, .of "pushed" ["newer"], .of "earlier" ["newer"]]

def quoted (s : String) : String := "\"" ++ s ++ "\""

def Hold.shown : Hold → String
  | .free => "null"
  | .of v _ => quoted v

def Reply.shown (r : Reply) : String :=
  let fields := (r.checkedOut.toList.map fun c => s!"\"checkedOut\":{quoted c}") ++
    (if r.unpushed = [] then [] else [s!"\"unpushed\":[{",".intercalate (r.unpushed.map quoted)}]"]) ++
    (if r.compared then ["\"compared\":true"] else [])
  "{" ++ ",".intercalate fields ++ "}"

/-- One merge of `pushed` from one hold: what the computer there sends, and what the merge does. -/
def row (hold : Hold) (peer copy : String) (t : There) : String :=
  let after := step { version := "pushed", hold, log := [] } (.merge t)
  let sent := match after.log with | .sent _ :: _ => true | _ => false
  let reply := if !t.inReach then quoted "out of reach" else if t.refuses then quoted "refused"
    else (reply t.peer t.copy "pushed").shown
  "{" ++ s!"\"hold\":{hold.shown},\"peer\":{quoted peer},\"copy\":{quoted copy},\"reply\":{reply},\"merges\":{sent},\"after\":{after.hold.shown}" ++ "}"

def rows : List String := holds.flatMap fun hold =>
  let newer := some (copyAt "newer" ["newer"] true)
  [row hold "current" "newer commit" ⟨false, false, .current, newer⟩,
   row hold "current" "newer commit" ⟨true, true, .current, newer⟩] ++
  peers.flatMap fun (peer, p) => copies.map fun (name, copy) => row hold peer name ⟨true, false, p, copy⟩

end UnpushedHold

def main : IO Unit := UnpushedHold.rows.forM IO.println

/-! Lean's own three axioms and nothing assumed: an unfinished proof would name `sorryAx` here. -/

/-- info: 'UnpushedHold.merged_only_after_a_clear_copy' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms UnpushedHold.merged_only_after_a_clear_copy
/-- info: 'UnpushedHold.clear_copy_merges' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms UnpushedHold.clear_copy_merges
/-- info: 'UnpushedHold.current_computer_settles' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms UnpushedHold.current_computer_settles
/-- info: 'UnpushedHold.failed_comparison_cannot_say' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms UnpushedHold.failed_comparison_cannot_say
/-- info: 'UnpushedHold.new_version_starts_free' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms UnpushedHold.new_version_starts_free
