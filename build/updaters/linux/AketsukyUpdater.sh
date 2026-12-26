#!/bin/bash
# AyMusic Updater Script for Linux
# Do not modify this file or the update process may break.

movefiles=false;
refreshed=false;
app=none;
i=1;

while [ "$i" -le $# ]; 
do
    if [ ${!i} = "--move-files" ] 
    then 
        movefiles=true;

    elif [ ${!i} = "--refreshed" ];
    then 
        refreshed=true;

    elif [ ${!i} = "--app" ];
    then ((i++)) 
        app=${!i};    
    fi
    i=$(( i + 1 ))

done;

if [ $refreshed = false ];
then
    echo "To fully start app, we need to detach this child to the parent process. Restarting..."
    "$0" "$@" --refreshed < /dev/null &> /dev/null & disown
    exit 0
else
    if [ $movefiles = true ];
    then
        echo "Waiting 2s..."
        sleep 2
        echo "Applying update..."
        current="$0"
        newstr=${current/"AketsukyUpdater.sh"/""}
        newstr=${newstr/"AketsukyUpdaterTEMP.sh"/""}
        # A setuid chrome-sandbox means the app needs it. Keep the working one aside until the
        # new one is set up: renaming it keeps its owner and permissions
        repair=false;
        if [ -u "$newstr/chrome-sandbox" ] && [ -e "$newstr/DownloadTemp/chrome-sandbox" ]; then
            mv -f "$newstr/chrome-sandbox" "$newstr/chrome-sandbox.old" && repair=true;
        fi
        cp -rf "$newstr/DownloadTemp/"* "$newstr/"
        rm -rf "$newstr/DownloadTemp/"
        echo "Updated finished. Launching $app..."
        chmod +x "$newstr/chrome_crashpad_handler"
        chmod +x "$newstr$app"
        # https://github.com/castlabs/electron-releases/issues/165
        unset CHROME_DESKTOP
        if [ $repair = true ]; then
            # Keep going if the session is closing, so that the old one still gets restored
            trap : HUP INT TERM
            # The new chrome-sandbox is not owned by root yet, so this runs without sandbox.
            # It only asks for the password and sets up chrome-sandbox, then quits
            "$newstr$app" --no-sandbox --repair-sandbox < /dev/null &> /dev/null
            if [ -u "$newstr/chrome-sandbox" ]; then
                rm -f "$newstr/chrome-sandbox.old"
            else
                mv -f "$newstr/chrome-sandbox.old" "$newstr/chrome-sandbox"
                # Do not start the app: it would find the same update and ask again in a loop
                notify-send -u critical -a "AyMusic" "Update" "Couldn't update. You need to accept the password request to update. Open AyMusic to try again."
                exit 1
            fi
        fi
        "$newstr$app" < /dev/null &> /dev/null & disown
        notify-send -a "AyMusic" "Update" "App updated successfully."
    	exit 0
    fi
fi
