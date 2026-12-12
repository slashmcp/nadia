$log = 'C:\Users\senti\nadia-push-stage\push3.log'
"START $(Get-Date -Format o)" | Out-File $log
cd C:\Users\senti\nadia-greenfield-pc
git pull --ff-only 2>&1 | Out-File $log -Append
robocopy C:\Users\senti\nadia-push-stage\tree3 C:\Users\senti\nadia-greenfield-pc /E /XD .git 2>&1 | Out-File $log -Append
git add -A 2>&1 | Out-File $log -Append
git commit -m "Add Google sign-in (Auth.js) - identity groundwork for memory" 2>&1 | Out-File $log -Append
git push origin main 2>&1 | Out-File $log -Append
"PUSH_EXIT=$LASTEXITCODE" | Out-File $log -Append
git log --oneline -2 2>&1 | Out-File $log -Append
"DONE" | Out-File $log -Append
