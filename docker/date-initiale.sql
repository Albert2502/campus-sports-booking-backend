-- Datele initiale ale aplicatiei, FARA date de test: regulile implicite,
-- cele patru sporturi si contul administratorului. Se ruleaza o singura data,
-- pe o baza de date noua, din folderul campus-sports-booking-backend
-- (manualul de utilizare, sectiunea 2.5):
--
--   docker compose exec -T db psql -U <DB_USER> -d <DB_NAME> -v email=admin@usv.ro
--     -v nume="Nume Prenume" -v parola=<parola temporara> < docker/date-initiale.sql
--
-- Emailul trebuie sa aiba domeniul din ALLOWED_EMAIL_DOMAIN (.env).
\set ON_ERROR_STOP on

BEGIN;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM users) THEN
    RAISE EXCEPTION 'Baza de date are deja conturi: datele initiale nu se mai incarca.';
  END IF;
END $$;

-- pgcrypto calculeaza hash-ul bcrypt al parolei; se sterge la final.
CREATE EXTENSION IF NOT EXISTS pgcrypto;

INSERT INTO booking_rules DEFAULT VALUES;
INSERT INTO sports (name) VALUES ('Fotbal'), ('Baschet'), ('Tenis'), ('Volei');
INSERT INTO users (email, password_hash, full_name, role)
VALUES (lower(trim(:'email')), crypt(:'parola', gen_salt('bf', 10)), trim(:'nume'), 'admin');

DROP EXTENSION pgcrypto;

COMMIT;

SELECT email AS "Administrator creat", full_name AS "Nume" FROM users WHERE role = 'admin';
