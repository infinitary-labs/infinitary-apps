set_option autoImplicit false

namespace OwnTaskCopy

inductive Mark where
  | missing | current | otherOrUnreadable
  deriving DecidableEq, Repr

inductive PathKind where
  | vacant | plain | linked | other
  deriving DecidableEq, Repr

inductive Decision where
  | vacant | plain | linkedAdmitted | linkedUnmarked | refuse
  deriving DecidableEq, Repr

structure Reading where
  kind : PathKind
  linksAgree : Bool
  projectAgrees : Bool
  mark : Mark
  legacyLocation : Bool
  deriving Repr

-- Admission cannot switch a branch, discard edits, or authorize recovery.
def ownership (r : Reading) : Decision :=
  match r.kind with
  | .vacant => .vacant
  | .plain => .plain
  | .other => .refuse
  | .linked =>
    if !(r.linksAgree && r.projectAgrees) then .refuse
    else match r.mark with
      | .current => .linkedAdmitted
      | .missing => if r.legacyLocation then .linkedUnmarked else .refuse
      | .otherOrUnreadable => .refuse

def AdmitsLinked (r : Reading) : Prop :=
  ownership r = .linkedAdmitted ∨ ownership r = .linkedUnmarked

theorem admitted_needs_reciprocal_links_and_project (r : Reading) :
    AdmitsLinked r → r.kind = .linked ∧ r.linksAgree = true ∧ r.projectAgrees = true := by
  rcases r with ⟨o, l, p, m, a⟩
  cases o <;> cases l <;> cases p <;> cases m <;> cases a <;>
    simp [AdmitsLinked, ownership]

theorem marked_admission_requires_exact_mark (r : Reading) :
    ownership r = .linkedAdmitted → r.mark = .current := by
  rcases r with ⟨o, l, p, m, a⟩
  cases o <;> cases l <;> cases p <;> cases m <;> cases a <;> simp [ownership]

theorem legacy_requires_absent_mark_and_location (r : Reading) :
    ownership r = .linkedUnmarked → r.mark = .missing ∧ r.legacyLocation = true := by
  rcases r with ⟨o, l, p, m, a⟩
  cases o <;> cases l <;> cases p <;> cases m <;> cases a <;> simp [ownership]

-- A missing Git entry spoils the links, not the distinction between a Git copy and a plain folder.
theorem missing_git_entry_is_refused (repo loc : Bool) (m : Mark) :
    ownership ⟨.linked, false, repo, m, loc⟩ = .refuse := by rfl

theorem plain_folder_retains_main_clear_choice :
    ownership ⟨.plain, false, false, .missing, true⟩ = .plain := by rfl

theorem old_copy_pool_and_handover_arrival_admitted :
    ownership ⟨.linked, true, true, .missing, true⟩ = .linkedUnmarked := by rfl

theorem matching_mark_is_admitted (loc : Bool) :
    ownership ⟨.linked, true, true, .current, loc⟩ = .linkedAdmitted := by rfl

def mayMovePoolSlot (target : PathKind) : Bool :=
  match target with
  | .vacant => true
  | _ => false

def mayUseArrival (sameSlot : Bool) (reading : Reading) : Bool :=
  sameSlot && (ownership reading == .linkedUnmarked)

theorem a_present_target_never_gets_a_pool_move (p : PathKind) :
    p ≠ .vacant → mayMovePoolSlot p = false := by
  cases p <;> simp [mayMovePoolSlot]

theorem an_arrival_must_be_the_admitted_slot (slot : Bool) (r : Reading) :
    mayUseArrival slot r = true → slot = true ∧ AdmitsLinked r := by
  unfold mayUseArrival
  simp [Bool.and_eq_true, AdmitsLinked]
  intro hs hm
  exact ⟨hs, Or.inr hm⟩

#print axioms admitted_needs_reciprocal_links_and_project
#print axioms marked_admission_requires_exact_mark
#print axioms legacy_requires_absent_mark_and_location
#print axioms an_arrival_must_be_the_admitted_slot

end OwnTaskCopy

private def caseRows : List (String × OwnTaskCopy.Reading) := [
  ("vacant", ⟨.vacant, false, false, .missing, true⟩),
  ("plain", ⟨.plain, false, false, .missing, true⟩),
  ("foreign", ⟨.linked, true, false, .missing, true⟩),
  ("brokenLink", ⟨.linked, false, true, .missing, true⟩),
  ("wrongMark", ⟨.linked, true, true, .otherOrUnreadable, true⟩),
  ("legacy", ⟨.linked, true, true, .missing, true⟩),
  ("marked", ⟨.linked, true, true, .current, true⟩),
  ("poolArrival", ⟨.linked, true, true, .missing, true⟩),
  ("handover", ⟨.linked, true, true, .missing, true⟩)
]

-- `lean --run OwnTaskCopy.lean` emits the expectations the real-Git tests read.
def main : IO Unit := do
  let rows := caseRows.map fun (name, reading) =>
    s!"  \"{name}\": \"{reprStr (OwnTaskCopy.ownership reading)}\""
  IO.println ("{\n" ++ String.intercalate ",\n" rows ++ "\n}")
