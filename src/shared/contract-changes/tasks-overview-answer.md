`inf:work:tasks`'s `input` may carry `overview`, the form of a by-key read's overview, and the answer then carries `overview`, the overview's words, in place of the row.
A home with this change answers a by-key read of one `field` with a row of that field, `task_id` and `key` alone, or, when the row lacks that field, with each of its field names set to null beside `task_id` and `key`.
A home without this change drops `overview` and answers the whole row, which a computer that runs work turns into the overview itself.
A computer without this change asks for no overview and gets the whole row, and reads a field from the one-field row as from the whole row.
