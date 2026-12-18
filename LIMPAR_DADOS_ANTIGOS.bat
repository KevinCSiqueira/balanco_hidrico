@echo off
rem Remove da pasta docs\dados os arquivos de usos da versão anterior (agora o usuário envia a consulta pelo site).
cd /d "%~dp0"
del /q docs\dados\usos_*.json docs\dados\dic.json docs\dados\qualidade.json docs\dados\sem_coordenadas.json 2>nul
echo Pronto. Abra o GitHub Desktop, confira as alteracoes, faca o commit e clique em Push origin.
pause
