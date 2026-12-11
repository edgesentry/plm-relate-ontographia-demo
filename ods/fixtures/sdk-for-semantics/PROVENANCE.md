# `ods/fixtures/sdk-for-semantics/` — provenance

Public ODS fixture files copied byte-for-byte from the **MIT**-licensed
repository [open-dataspaces/SDK-for-semantics][repo] (Copyright (c) 2026 Open
Dataspaces; license text kept as `LICENSE` in this directory).

[repo]: https://github.com/open-dataspaces/SDK-for-semantics

- **Commit:** `78065da562228b58be42cca4d6fbdcf407713c54`
- **Upstream paths:** all files live under `Documents/WebServiceAspectModel/`
  in the upstream repository and keep the same subpaths here.

## Files and digests

| File (relative to this directory) | sha256 |
| --- | --- |
| `LICENSE` | `ac5b3a8fe2e07a78ccccbb8e4e63c7abcac311ff803f6c637cb7f4b59ca1ab08` |
| `UASL_AspectModel/UASL_API.ttl` | `2a70653d350f35837e7c61b4ffa533e93bb23b5c79c7efa0c820758629bc758b` |
| `UASL_AspectModel/UASL_AspectModel.ttl` | `64f47ce387bfd3d5ebaacc8349df7fa7df3f96df6aed9906f2ec5a8179f985ba` |
| `UASL_AspectModel/UASL_Instance.ttl` | `701d20830e5156a49ddf1fee8ba1e888df5a28253827f3cb3b5655f214375dbb` |
| `DiscoveryService/PortDiscoveryService/PortDiscoveryService_API.ttl` | `5ebec742541fcc67bb86a719f711feb38964e5646ecb670f2e07f3c2765cf244` |
| `DiscoveryService/PortDiscoveryService/PortDiscoveryService_AspectModel.ttl` | `7609fcb6141fd091c6e49655cfcd52abf96df3d6214ca3bb0ae80180938eeddb` |
| `DiscoveryService/PortDiscoveryService/PortDiscoveryService_Instance.ttl` | `4f8bcf3b102c71effa9d7f89b440b5a3af8d027f4407d6851b21601c9c45ff06` |

Only the `*_AspectModel.ttl` files are loaded as ontologies (through the
Ontographia SAMM adapter). The `*_API.ttl` and `*_Instance.ttl` files are
recorded connection metadata: the catalog reader uses the instance file to find
the service's aspect URN, and no API or instance file is ever passed to
`buildCypher`.
