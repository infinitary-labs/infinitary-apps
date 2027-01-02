# Virtual machines on a Linux computer

- A project's `runsIn` and a task's may also be `lima`: Lima holds a Linux virtual machine for each task on a Linux computer that offers KVM.
- `inf:repos:configure` takes it; an older home refuses it, as it does any name it does not know.
- `inf:session:open`, `inf:working-copy:prepare` and `inf:working-copy:move-in` carry it only to a computer with this change, and the home says that any other must be updated.
- The optional last argument of `inf:computers:container-apps` and of the order `inf:computer:container-apps` may also carry `"lima": true`, which adds how Lima is there.
  Without it the answer leaves Lima out, since an asker from before this change reads no other name.
- The home sends the order `lima` only to a computer with this change, and marks nothing at Lima for one without it.
- How a container app is there may also be `needs-kvm`, `needs-access` or `needs-qemu`, which only Lima is said to be, and may carry the optional `command` a person runs there to change that.
- The required programs of a placement reading may name `container-runtime.lima`; an older computer finds no program of that name, and answers so.
