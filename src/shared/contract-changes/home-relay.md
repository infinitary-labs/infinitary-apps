# A relay carries a paired device's connection from any network

A new request, `inf:devices:relay:set`, sets the relay this computer's devices reach it through, as `host:port`, or turns it off with null, and answers where devices find this computer.
Where devices find this computer (`deviceAddressesSchema`) adds an optional `relay`: its address, where this computer's way out to it stands, and the relay's word when it refused this computer.
A device on the list adds an optional `throughRelay` when its newest connection came through that relay.
The welcome and `inf:home:routes` add an optional `relay`, the address a device dials after every address it has, through the same pinned TLS.
A view from before this change is never sent `relay` or `throughRelay`: its first mate's computer leaves them out of the read's answer, out of the answer to setting an address and out of the pushes, so a strict older window still reads them.
A device from before this change ignores the welcome's and the routes push's `relay`, as it does any field it does not know, and dials only the addresses it has.
`inf:standby:other-home` adds an optional `relay`: the relay a window reached the second home through, where none of that home's own addresses answered. A home from before this change is never sent it.
