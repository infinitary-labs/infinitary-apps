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
  -- An older copy is at the expected managed path or a saved path on a branch the task owns.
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

def Decision.label : Decision → String
  | .vacant => "vacant"
  | .plain => "plain"
  | .linkedAdmitted => "linkedAdmitted"
  | .linkedUnmarked => "linkedUnmarked"
  | .refuse => "refuse"

structure RelocationReading where
  managedPath : Bool
  sameTaskMark : Bool
  oldDataGone : Bool
  intendedEntry : Bool
  linkingPathsAgree : Bool
  taskBranch : Bool

-- Relocation can recover the same copy; it cannot choose a different one.
def repairs (r : RelocationReading) : Bool :=
  r.managedPath && r.sameTaskMark && r.oldDataGone && r.intendedEntry &&
    r.linkingPathsAgree && r.taskBranch

theorem repair_needs_the_same_managed_copy_and_no_old_data (r : RelocationReading) :
    repairs r = true → r.managedPath = true ∧ r.sameTaskMark = true ∧ r.oldDataGone = true ∧
      r.intendedEntry = true ∧ r.linkingPathsAgree = true ∧ r.taskBranch = true := by
  rcases r with ⟨p, m, d, e, l, b⟩
  cases p <;> cases m <;> cases d <;> cases e <;> cases l <;> cases b <;> simp [repairs]

inductive PruneEntry where
  | waiting | missingOwn | unrelated | userLocked

def prunes : PruneEntry → Bool
  | .waiting | .userLocked => false
  | .missingOwn | .unrelated => true

theorem prune_keeps_a_waiting_copy_without_blocking_another_entry :
    prunes .waiting = false ∧ prunes .userLocked = false ∧
    prunes .unrelated = true ∧ prunes .missingOwn = true := by decide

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
  ("handover", ⟨.linked, true, true, .missing, true⟩),
  ("savedOutside", ⟨.linked, true, true, .missing, true⟩),
  ("unconfirmedOutside", ⟨.linked, true, true, .missing, false⟩),
  ("relocatedMark", ⟨.linked, true, true, .otherOrUnreadable, true⟩)
]

private def repairRows : List (String × OwnTaskCopy.RelocationReading) := [
  ("movedData", ⟨true, true, true, true, true, true⟩),
  ("oldDataStillThere", ⟨true, true, false, true, true, true⟩),
  ("wrongEntry", ⟨true, true, true, false, true, true⟩),
  ("wrongBacklink", ⟨true, true, true, true, false, true⟩),
  ("wrongRelocatedBranch", ⟨true, true, true, true, true, false⟩)
]

-- `lean --run OwnTaskCopy.lean` emits the expectations the real-Git tests read.
def main : IO Unit := do
  let owned := caseRows.map fun (name, reading) =>
    s!"  \"{name}\": \"{(OwnTaskCopy.ownership reading).label}\""
  let moved := repairRows.map fun (name, reading) =>
    s!"  \"{name}\": \"{if OwnTaskCopy.repairs reading then "repaired" else "leftAlone"}\""
  let cleanupRows : List (String × OwnTaskCopy.PruneEntry) := [
    ("pruneWaitingCopy", .waiting), ("pruneMissingOwnCopy", .missingOwn),
    ("pruneUnrelatedEntry", .unrelated), ("pruneUserLockedCopy", .userLocked)
  ]
  let cleanup := cleanupRows.map fun (name, entry) =>
    s!"  \"{name}\": \"{if OwnTaskCopy.prunes entry then "pruned" else "retained"}\""
  IO.println ("{\n" ++ String.intercalate ",\n" (owned ++ moved ++ cleanup) ++ "\n}")
