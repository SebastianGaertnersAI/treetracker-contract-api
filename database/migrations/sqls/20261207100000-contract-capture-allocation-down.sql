-- Destructive rollback: removes allocation evidence. Never run after payment integration without review.
DROP TABLE contracts.contract_capture;
DROP INDEX contracts.contract_one_signed_project_grower;
