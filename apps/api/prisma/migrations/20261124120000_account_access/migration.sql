CREATE TYPE "AccountAccess" AS ENUM ('NONE', 'SEE', 'READ', 'WRITE');
ALTER TABLE accounts
  ADD COLUMN others_access "AccountAccess" NOT NULL DEFAULT 'WRITE',
  ADD COLUMN transfer_label varchar(100);

CREATE TABLE account_owners (
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE ON UPDATE CASCADE,
  person_id uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  PRIMARY KEY (account_id, person_id)
);
CREATE INDEX account_owners_person_id_idx ON account_owners(person_id);
INSERT INTO account_owners (account_id, person_id)
SELECT id, owner_person_id FROM accounts WHERE owner_person_id IS NOT NULL;
