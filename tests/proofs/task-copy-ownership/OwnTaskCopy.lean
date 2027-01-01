set_option autoImplicit false

namespace OwnTaskCopy

-- The branch name is not a project or ownership credential.
def mayUse (sameProject links owner branch : Bool) : Bool :=
  sameProject && links && owner && branch

theorem use_needs_project_and_links (p l o b : Bool) :
    mayUse p l o b = true → p = true ∧ l = true := by
  cases p <;> cases l <;> simp [mayUse]

-- A restore can change the note's file identity; the Git entry still owns the mark.
def mayReconnect (mark oldGone reciprocal branch : Bool) : Bool :=
  mark && oldGone && reciprocal && branch

theorem reconnect_needs_mark_branch_and_absent_old_data (m d l b : Bool) :
    mayReconnect m d l b = true → m = true ∧ d = true ∧ l = true ∧ b = true := by
  cases m <;> cases d <;> cases l <;> cases b <;> simp [mayReconnect]

end OwnTaskCopy

-- The real-Git startup cases read these decisions.
def main : IO Unit := do
  let use := OwnTaskCopy.mayUse
  let reconnect := OwnTaskCopy.mayReconnect
  let rows := [
    ("foreign", if use false true true true then "start" else "refuse"),
    ("legacy", if use true true true true then "start" else "refuse"),
    ("wrongMark", if use true true false true then "start" else "refuse"),
    ("movedData", if reconnect true true true true then "repaired" else "leftAlone"),
    ("oldDataStillThere", if reconnect true false true true then "repaired" else "leftAlone")
  ]
  let lines := rows.map fun (name, value) => s!"  \"{name}\": \"{value}\""
  IO.println ("{\n" ++ String.intercalate ",\n" lines ++ "\n}")
