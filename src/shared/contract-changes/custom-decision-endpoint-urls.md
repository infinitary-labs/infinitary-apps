Custom decision definitions accept exactly one of `baseUrl` (append `/systemone`) and `endpointUrl` (send to the exact URL).
Decisions advertises `customDecisionEndpointUrls` to views that list this change; a newer view hides the full URL option when its home does not advertise it.
Older views still read the address in file approvals and can add base URLs.
