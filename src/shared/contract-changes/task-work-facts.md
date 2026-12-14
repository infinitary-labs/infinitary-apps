# A task's resource row carries its work facts, and a shell call's start carries its command

A task's row in the resource observation may carry `work`: the names of its running programs, their processor use over the last ten minutes, how long they have used under a twentieth of a core, and the last program to end, all as durations with no clock.
A `tool_start` event for a shell call may carry `command`, the call's command cut to one line of 200 characters.
An older computer sends neither field, and the home then omits the facts from its wakes and says nothing about them.
An older home reads the observation with its schema, which drops `work`, and shows `tool_start` without `command`.
