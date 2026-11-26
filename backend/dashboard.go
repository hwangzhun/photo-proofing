package main

import "net/http"

func (app *backend) dashboardPage(response http.ResponseWriter, request *http.Request, user adminUser) error {
	return writeQueryJSON(response, request, app.db, `
WITH projects AS (SELECT * FROM "Project" WHERE "ownerId"=$1),
photos AS (SELECT i.* FROM "Photo" i JOIN projects p ON p.id=i."projectId"),
recent AS (SELECT * FROM projects ORDER BY "updatedAt" DESC LIMIT 6),
submissions AS (
  SELECT s.id,s."projectId",s."submittedAt" AT TIME ZONE 'UTC' AS "submittedAt",p.name,ses."clientName"
  FROM "SelectionSubmission" s JOIN projects p ON p.id=s."projectId"
  JOIN "SelectionSession" ses ON ses.id=s."selectionSessionId" ORDER BY s."submittedAt" DESC LIMIT 6
)
SELECT jsonb_build_object(
  'counts',COALESCE((SELECT jsonb_object_agg(status,total) FROM (SELECT status,count(*) total FROM projects GROUP BY status) s),'{}'),
  'tasks',(SELECT count(*) FROM "RetouchTask" r JOIN projects p ON p.id=r."projectId" WHERE r.status<>'DONE'),
  'recent',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',p.id,'name',p.name,'clientName',p."clientName",'status',p.status,
    'photos',(SELECT count(*) FROM "Photo" i WHERE i."projectId"=p.id AND i."processingStatus"='READY')) ORDER BY p."updatedAt" DESC) FROM recent p),'[]'),
  'submissions',COALESCE((SELECT jsonb_agg(to_jsonb(s) ORDER BY s."submittedAt" DESC) FROM submissions s),'[]'),
  'bytes',COALESCE((SELECT sum("fileSize") FROM photos WHERE "processingStatus"<>'UPLOADING'),0)
    +COALESCE((SELECT sum(v."fileSize") FROM "PhotoVariant" v JOIN photos i ON i.id=v."photoId"),0),
  'timezone',(SELECT timezone FROM "WorkspaceSettings" WHERE "ownerId"=$1)
)`, user.ID)
}

func (app *backend) storagePage(response http.ResponseWriter, request *http.Request, user adminUser) error {
	return writeQueryJSON(response, request, app.db, `
WITH projects AS (SELECT id,name FROM "Project" WHERE "ownerId"=$1),
originals AS (
  SELECT i."projectId",count(*) total,sum(i."fileSize") bytes FROM "Photo" i JOIN projects p ON p.id=i."projectId"
  WHERE i."processingStatus"<>'UPLOADING' GROUP BY i."projectId"
), variants AS (
  SELECT i."projectId",count(*) total,sum(v."fileSize") bytes FROM "PhotoVariant" v
  JOIN "Photo" i ON i.id=v."photoId" JOIN projects p ON p.id=i."projectId" GROUP BY i."projectId"
), usage AS (
  SELECT p.id,p.name,COALESCE(i.bytes,0) originals,COALESCE(v.bytes,0) variants FROM projects p
  LEFT JOIN originals i ON p.id=i."projectId" LEFT JOIN variants v ON p.id=v."projectId"
  ORDER BY originals DESC,variants DESC,p.name LIMIT 50
), exports AS (
  SELECT e.id,e."expiresAt" AT TIME ZONE 'UTC' AS "expiresAt",p.name FROM "ExportJob" e JOIN projects p ON p.id=e."projectId"
  WHERE e.status='READY' AND e."expiresAt">now() AT TIME ZONE 'UTC' ORDER BY e."expiresAt" LIMIT 20
)
SELECT jsonb_build_object(
  'originalCount',COALESCE((SELECT sum(total) FROM originals),0),'originalBytes',COALESCE((SELECT sum(bytes) FROM originals),0),
  'variantCount',COALESCE((SELECT sum(total) FROM variants),0),'variantBytes',COALESCE((SELECT sum(bytes) FROM variants),0),
  'projects',COALESCE((SELECT jsonb_agg(to_jsonb(u) ORDER BY u.originals DESC,u.variants DESC,u.name) FROM usage u),'[]'),
  'exports',COALESCE((SELECT jsonb_agg(to_jsonb(e) ORDER BY e."expiresAt") FROM exports e),'[]'),
  'timezone',(SELECT timezone FROM "WorkspaceSettings" WHERE "ownerId"=$1),
  'activeStorage',(SELECT jsonb_build_object('provider',provider,'bucket',bucket) FROM "StorageConfig" WHERE "ownerId"=$1 AND active LIMIT 1),
  'defaultBucket',$2::text
)`, user.ID, app.storage.Bucket)
}
