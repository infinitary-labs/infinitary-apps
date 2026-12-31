# Background job output

A background job completes when its shell exits, even when a program it started still holds the output pipe.
Infinitary gives pending output a short time to arrive before reporting the result.
It then drains the pipe without saving later output or stopping the program.
