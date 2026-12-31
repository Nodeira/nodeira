package main

import (
	"context"
	"io"
	"net/http"
	"os"
)

func serveDatabase(w http.ResponseWriter, r *http.Request) {
	archiveResponse(w, r, backupSlots, "nodeira-backup.tar", "application/x-tar", func(ctx context.Context, out io.Writer) error {
		return dumpDatabase(ctx, out, os.Getenv("NODEIRA_DATABASE_URL"))
	})
}
