# Sample Dentrix-style export (synthetic)

Made-up data shaped like a typical Dentrix conversion: one CSV per list,
Dentrix-style column headings, MM/DD/YYYY dates, `C` / `TP` / `EC` procedure
statuses, `$1,234.56` amounts. Six families, three providers.

It is **not** a real Dentrix file. Real exports differ by Dentrix version and by
how they were pulled (reports, ODBC views, a conversion vendor), which is why
every file goes through the column-mapping step.

It deliberately contains things the import should catch:

- a supernumerary tooth (#51) on a planned extraction
- a procedure marked deleted (`D`)
- an appointment with no length
- a recall type that isn't standard (`FLUORIDE`)
- a bad email address
- a family whose stated balance ($35.00) has no ledger behind it, so
  reconciliation flags it

Used by `src/lib/import/import.test.ts` and by "Load the sample export" on the
Import screen (development only).
