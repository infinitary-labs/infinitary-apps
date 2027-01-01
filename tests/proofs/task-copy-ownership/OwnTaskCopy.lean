set_option autoImplicit false

namespace OwnTaskCopy

-- The branch name is not a project or ownership credential.
def mayUse (sameProject links owner branch : Bool) : Bool :=
  sameProject && links && owner && branch

theorem use_needs_project_and_links (p l o b : Bool) :
    mayUse p l o b = true → p = true ∧ l = true := by
  cases p <;> cases l <;> simp [mayUse]

-- The persisted note identifies the pointer; the worktree mark identifies the Git entry.
def mayReconnect (note mark oldGone reciprocal branch : Bool) : Bool :=
  note && mark && oldGone && reciprocal && branch

theorem reconnect_needs_both_identifiers_and_absent_old_data (n m d l b : Bool) :
    mayReconnect n m d l b = true → n = true ∧ m = true ∧ d = true := by
  cases n <;> cases m <;> cases d <;> simp [mayReconnect]

end OwnTaskCopy

-- The real-Git startup cases read these decisions.
def main : IO Unit := do
  let use := OwnTaskCopy.mayUse
  let reconnect := OwnTaskCopy.mayReconnect
  let rows := [
    ("foreign", if use false true true true then "start" else "refuse"),
    ("legacy", if use true true true true then "start" else "refuse"),
    ("wrongMark", if use true true false true then "start" else "refuse"),
    ("movedData", if reconnect true true true true true then "repaired" else "leftAlone"),
    ("oldDataStillThere", if reconnect true true false true true then "repaired" else "leftAlone")
  ]
  let lines := rows.map fun (name, value) => s!"  \"{name}\": \"{value}\""
  IO.println ("{\n" ++ String.intercalate ",\n" lines ++ "\n}")
