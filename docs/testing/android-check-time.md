# What keeps the Android check inside its time limit

Repo rule: this is how this repository's Android check runs, and no app behavior reads it.

The `checks` job of `android.yml` has 40 minutes, and a run with nothing wrong takes about 12 to 18.
Two things can take it past the limit with every test passing.

## A screen with a spinner

`ScreenPicturesTest` draws each screen in `PICTURED_SCREENS` with the phone's animations off,
as Android's own Remove animations setting leaves them (`pictureScreen`).
The drawing waits until the window has nothing left to do, and a turning spinner asks for another frame in every frame.
Followed that way, one screen with a spinner takes three minutes a picture, 18 minutes for its six looks.
`SpinnerPictureTest` holds that a spinner costs a picture under five seconds of the phone's clock.
A test that draws a whole screen another way turns the animations off too.

## A refused download

Gradle checks again for each file it recorded missing a day or more ago.
While Maven Central refuses, each online Gradle run waits out the job's seven tries, over five minutes, before it goes on with what it holds.
So only the job's own build runs online, and the three builds of `scripts/android-play-handover.ts` run offline on what it fetched:

```sh
cd android && ./gradlew :kit:build :app:assembleDebug :app:lintVitalRelease :app:testDebugUnitTest
cd .. && node scripts/android-play-handover.ts
```

A Gradle build added to the job after that one runs offline too, unless fetching is its purpose,
as it is for the fill's `:app:fetchJourneyInputs :app:bundleRelease`.
