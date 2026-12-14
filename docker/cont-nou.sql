-- Adauga un cont (student, profesor sau admin) cu o parola temporara, din
-- folderul campus-sports-booking-backend (manualul de utilizare, sectiunea 2.6):
--
--   docker compose exec -T db psql -U <DB_USER> -d <DB_NAME> -v email=prenume.nume@usv.ro
--     -v nume="Prenume Nume" -v rol=student -v parola=<parola temporara> < docker/cont-nou.sql
--
-- Emailul trebuie sa aiba domeniul din ALLOWED_EMAIL_DOMAIN (.env); un email
-- deja folosit este refuzat.
\set ON_ERROR_STOP on

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgcrypto;

INSERT INTO users (email, password_hash, full_name, role)
VALUES (
  lower(trim(:'email')),
  crypt(:'parola', gen_salt('bf', 10)),
  trim(:'nume'),
  -- profesor -> teacher; alt rol decat student, profesor sau admin da eroarea
  -- "invalid input value for enum user_role".
  (CASE :'rol' WHEN 'profesor' THEN 'teacher' ELSE :'rol' END)::user_role
);

DROP EXTENSION pgcrypto;

COMMIT;

SELECT email AS "Cont creat", full_name AS "Nume", role AS "Rol"
FROM users WHERE email = lower(trim(:'email'));
