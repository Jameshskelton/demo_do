# MVP Rollback Runbook

If a production deploy goes wrong:

1. roll back the App Platform app to the previous successful deployment
2. stop the worker if retries are amplifying a bad release
3. redeploy the previous Function package if the failure is in `pipeline/process-object`
4. keep the database and Spaces bucket in place unless you are doing a full teardown
5. preserve failed job rows and logs until the incident is understood

Only do a full teardown if you are intentionally destroying the MVP:

1. remove App Platform components that reference this repo
2. delete the Functions namespace if it is unused
3. delete the Spaces bucket only after confirming no required files are stored in it
4. delete the Managed PostgreSQL cluster only after confirming no required state is stored in it
5. revoke the Spaces access key, Functions namespace access key, and Gradient model access key

Treat bucket and database deletion as destructive actions and confirm they are empty first.
