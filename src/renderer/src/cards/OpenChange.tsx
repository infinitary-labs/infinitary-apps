import { type ComponentProps, lazy, Suspense } from "react";

/** Loaded on the first change opened: the library that draws its lines is large. */
const ChangeReader = lazy(() =>
  import("./ChangeReader").then((module) => ({ default: module.ChangeReader })),
);

export function OpenChange(props: ComponentProps<typeof ChangeReader>) {
  return (
    <Suspense fallback={null}>
      <ChangeReader key={props.cardId} {...props} />
    </Suspense>
  );
}
