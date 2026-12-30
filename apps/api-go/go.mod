module nodeira.local/sync

go 1.24.0

require github.com/jackc/pgx/v5 v5.7.5

require github.com/skip2/go-qrcode v0.0.0-20200617195104-da1b6568686e

require (
	github.com/jackc/pgpassfile v1.0.0 // indirect
	github.com/jackc/pgservicefile v0.0.0-20240606120523-5a60cdf6a761 // indirect
	github.com/jackc/puddle/v2 v2.2.2 // indirect
	golang.org/x/sync v0.13.0 // indirect
	golang.org/x/sys v0.32.0 // indirect
	golang.org/x/text v0.24.0 // indirect
)

require (
	github.com/coreos/go-oidc/v3 v3.14.1
	github.com/go-jose/go-jose/v4 v4.0.5
	github.com/santhosh-tekuri/jsonschema/v6 v6.0.2
	golang.org/x/crypto v0.37.0
	golang.org/x/oauth2 v0.30.0
	nodeira.local/document-spec v0.0.0
	nodeira.local/plugin-spec v0.0.0
)

replace nodeira.local/document-spec => ../../packages/document-spec

replace nodeira.local/plugin-spec => ../../packages/plugin-spec
