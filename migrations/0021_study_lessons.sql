CREATE TABLE "study_lessons" (
	"start_date" date NOT NULL,
	"language" text NOT NULL,
	"manual" text NOT NULL,
	"title" text NOT NULL,
	"passage" text NOT NULL,
	"url" text NOT NULL,
	"content" text NOT NULL,
	CONSTRAINT "study_lessons_start_date_language_pk" PRIMARY KEY("start_date","language")
);
