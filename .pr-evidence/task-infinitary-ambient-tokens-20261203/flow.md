```mermaid
flowchart LR
  subgraph Before
    A1[Dock launch] --> B1[ask interactive shell]
    B1 -- timeout --> C1[stale Keychain login]
    C1 --> D1[403 oauth_org_not_allowed]
  end
  subgraph After
    A2[Dock launch] --> F2[read ~/.config/claude-tokens/*.token, mode 600]
    F2 --> G2[Claude runs on the first usable token]
    B2[interactive shell timeout] -. logged in plain words .-> F2
  end
```
