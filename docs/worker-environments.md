# Worker environments

Infinitary drafts an open standard for the places an agent orchestrator's workers run: containers, virtual machines and cloud sandboxes.
The standard's own text is `worker-environments/README.md`, and it speaks to every orchestrator, not to this app.
This page owns how the app holds to it.
Nothing in the app runs in an environment, and no setting names one.

## What is where

- `worker-environments/schemas/`: one JSON schema for each part, which the drivers, the host and the kit all read through `lib/schema.ts`.
- `worker-environments/lib/`: the protocol's types and rules, both ends of the serve and exec faces, and the outside half of carried services.
- `worker-environments/helpers/`: the shell scripts an orchestrator copies inside, for the journal and for a carried service.
- `worker-environments/drivers/container/`: the driver for the `docker`, `podman` and Apple `container` command lines.
- `worker-environments/kit/`: the checks that run against any driver.
- `src/core/environments/driverHost.ts`: the one way the app's code reaches a driver.

Plain Node starts the driver and the kit from their TypeScript, so everything under `worker-environments/` imports with `.ts` endings and uses no package.
Nothing there imports the app.

## The driver host

A driver is a separate program that the person may not have from us, so the host holds the standard's six rules itself and trusts no answer:

- It adds the owner to every spec, and refuses to read, run in or destroy an environment of another owner.
- It asks a driver once for an id, however many callers ask at the same time, and refuses another spec under that id.
- It refuses what the driver's own capabilities say it cannot honor, before asking.
- It compares each new environment with its spec, field by field, and destroys one that is less than was asked.
- It destroys an environment again when its create was still on its way, and never starts that id after.
- It refuses a paid environment without a lease that outlives the driver.

Every rejection is an `EnvironmentError`, whose failure says whether it is the provider's, the request's or the task's.
A driver that ended is started again for the next call.
The host never repeats a request on its own, because a repeat is the caller's choice and create is safe to repeat.

## What the container driver remembers

A container that is gone cannot say that it was destroyed, so the driver keeps a small folder for each id:
a claim with the id's owner and spec digest, and marks that are written once and never change.
Destroy writes its mark before it looks for the container, and create looks for the mark after its container exists and before it starts it.
Whichever comes first, one of the two sees the other.

The container's first process keeps the lease, so it runs out with nothing alive outside.
A container whose lease ran out is not started again.

A runtime's client leaves its command running when the client ends, so the exec face marks each command's processes with a variable and ends every process that carries it.

A runtime inside a virtual machine can mount an empty folder in place of one it was not given.
The driver puts a file with a random name in a shared workspace, looks for it inside, removes it, and refuses the workspace when it was not there.

## The kit on every change

`worker-environments.yml` runs the kit on Docker and Podman for each change to the standard, the host or a driver (`docs/testing/own-files-checks.md`).
GitHub's Macs cannot start a virtual machine, so a change to the container driver or the kit also runs it on Apple `container`, on a Mac whose `container` service is running:

```sh
node worker-environments/kit/run.ts -- node "$PWD/worker-environments/drivers/container/main.ts" --runtime container
```

The kit makes its environments under an owner of its own, and destroys them when it ends.

The rules that must hold in every order of events are bounded checks:
`tests/worker-environments/` drives the real container driver over a runtime kept in memory,
and `src/core/environments/driverHost.bounded.test.ts` the real host over a careless driver.
`tests/helpers/everyOrder.ts` lets one waiting step through at a time and tries every choice.
