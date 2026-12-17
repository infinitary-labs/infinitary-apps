# A phone says its app can approve secret uses

A phone's hello lists `phone-secret-approvals` when its app can set up an approval key and allow or refuse a secret use with it (`inf:secrets:approvals`, `inf:secrets:enroll`, `inf:secrets:decide`).
A home that lists the change keeps, on the phone's device row, that its last hello listed it, and adds an optional `approvesSecrets` to that phone's device entry; a phone whose last hello did not list it has no such field.
Settings -> Devices shows an Android phone's Approves secret uses switch only when its entry has `approvesSecrets`, or the phone is already set up to approve or is being asked; an iPhone, an iPad and a computer keep the rule they had.
A view that does not list this change is sent the device list without `approvesSecrets`, since it reads the list strictly.
A home from before ignores the name in a hello, and its Devices keeps showing the switch on every phone, as it did.
