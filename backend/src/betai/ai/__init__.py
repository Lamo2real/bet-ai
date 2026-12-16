"""The AI analyst: a language model writes a short plain-words read of one pick (ADR 0020).

Read only. Nothing in this package may create a bet intent, call a bookmaker adapter, change
settings or stakes, or touch the database: ``tests/ai/test_boundaries.py`` checks the imports.
The model sees only the pick's own data (``facts.build_fact_sheet``) and, for a follow-up, the
person's question. Its answer is checked (``output.clean_output``) before anyone sees it.

* ``facts``    the fact sheet, the system prompt and the answer schema
* ``output``   checks and trims the model's answer (unknown fact keys, lengths, profit claims)
* ``clients``  Anthropic and OpenAI, through their official Python SDKs
* ``keys``     where the API keys come from (Secrets Manager on AWS, the environment locally)
* ``jobs``     the job message and the result, as data
* ``run``      one job from start to finish, never raises
* ``results``  where results are kept (S3 on AWS, memory locally)
* ``handler``  the analyst Lambda (SQS trigger, outside the private network)
* ``runner``   how the API hands a job over (the queue on AWS, in process locally)
* ``keys_admin`` the administrator's "AI keys" Lambda: write only, never reads a key back
"""
